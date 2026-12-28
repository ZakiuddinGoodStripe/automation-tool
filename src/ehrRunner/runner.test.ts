import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listPending = vi.fn();
vi.mock('../api/pendingRequests', () => ({
  listPendingRequests: (...a: unknown[]) => listPending(...a),
  markEhrConfirmation: vi.fn(),
  markRequestCancelled: vi.fn(),
  markRequestScheduled: vi.fn(),
}));

const sendNote = vi.fn();
vi.mock('../api/ehrNote', () => ({ sendEhrNote: (...a: unknown[]) => sendNote(...a) }));

vi.mock('../api/claimRequest', () => ({ claimRequest: vi.fn(), clientId: async () => 'c1' }));

import { markRequestCancelled, markRequestScheduled } from '../api/pendingRequests';
import { claimRequest } from '../api/claimRequest';
import { ClaimRefusedError, SendAppointmentsError } from '../api/sendAppointments';
import { createRunner, nextLabel } from './runner';
import { toEhrTime } from '../appointments/pendingRequests';
import { findVisitById, toAppointment, toDateKey, type RawEvent } from '../appointments/appointments';
import { RUN_LOG_KEY, RUN_STATE_KEY, STAGE_REQUESTS_KEY, STAGES_KEY, SYNC_JOB, SYNC_WIDE_JOB, type RunState } from './runState';
import type { SendDeps } from '../api/sendAppointments';
import type { SyncOutcome } from './calendarSync';

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('runner sync job', () => {
  let session: Record<string, unknown>;
  let running: string[];
  let events: string[];
  let outcome: SyncOutcome;

  const make = () => createRunner({} as SendDeps, async () => {
    running.push('sync');
    events.push('sync:start');
    await new Promise((r) => setTimeout(r, 5));
    events.push(`sync:end(running=${running.length})`);
    running.pop();
    return outcome;
  });
  const stored = () => session[RUN_STATE_KEY] as RunState;

  beforeEach(() => {
    session = {};
    running = [];
    events = [];
    outcome = { kind: 'sent' };
    listPending.mockReset();
    listPending.mockImplementation(async () => {
      running.push('booking');
      events.push('booking:start');
      await new Promise((r) => setTimeout(r, 5));
      events.push(`booking:end(running=${running.length})`);
      running.pop();
      return []; // nothing left to do for it: the run ends at once
    });
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: { get: async () => ({}), set: async () => undefined },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('enqueueSync adds the job once, at the back, and not while it is running', async () => {
    const runner = make();
    // Hold the pump on a booking so the queue can be looked at.
    let release!: () => void;
    listPending.mockImplementationOnce(() => new Promise((r) => (release = () => r([]))));
    await runner.enqueue('a');
    await settle();
    await runner.enqueue('b');
    await runner.enqueueSync();
    await runner.enqueueSync();
    expect(stored().queue).toEqual(['b', SYNC_JOB]);
    release();
    await settle();
    await settle();
    expect(events.filter((e) => e === 'sync:start')).toHaveLength(1);
  });

  it('does not queue a second sync while one is running', async () => {
    let release!: () => void;
    const runner = createRunner({} as SendDeps, () => new Promise<SyncOutcome>((r) => (release = () => r({ kind: 'sent' }))));
    await runner.enqueueSync();
    await settle();
    expect(stored().busy?.id).toBe(SYNC_JOB);
    await runner.enqueueSync();
    expect(stored().queue).toEqual([]);
    release();
    await settle();
  });

  it('runs a booking queued before the sync first, and never both at once', async () => {
    const runner = make();
    let release!: () => void;
    listPending.mockImplementationOnce(() => {
      events.push('booking:start');
      return new Promise((r) => (release = () => r([])));
    });
    await runner.enqueue('a');
    await settle();
    await runner.enqueueSync();
    await runner.enqueue('b'); // later than the sync
    release();
    await settle();
    await settle();
    const order = events.filter((e) => /:start$/.test(e));
    expect(order).toEqual(['booking:start', 'sync:start', 'booking:start']);
    expect(events.filter((e) => /end\(running=/.test(e)).every((e) => e.endsWith('running=1)'))).toBe(true);
  });

  it('records a sent sync, a failed sync, and keeps the last result on a skip', async () => {
    const runner = make();
    await runner.enqueueSync();
    await settle();
    expect(stored().lastSync).toMatchObject({ ok: true });
    const first = stored().lastSync;
    outcome = { kind: 'skipped', reason: 'A booking is in progress.' };
    await runner.enqueueSync();
    await settle();
    expect(stored().lastSync).toEqual(first);
    outcome = { kind: 'failed', text: 'Boom' };
    await runner.enqueueSync();
    await settle();
    expect(stored().lastSync).toMatchObject({ ok: false, text: 'Boom' });
    expect(stored().busy).toBeNull();
  });

  it('status ignores the sync job', async () => {
    let release!: () => void;
    const runner = createRunner({} as SendDeps, () => new Promise<SyncOutcome>((r) => (release = () => r({ kind: 'sent' }))));
    await runner.enqueueSync();
    await settle();
    expect(await runner.status(SYNC_JOB)).toEqual({ state: 'none' });
    release();
    await settle();
  });
});

describe('runner stop', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let closeReply: unknown;
  let dayVisits: unknown[];

  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee' },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const visit = { appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '09:00', status: [] };
  const stage = { before: [], step: 'opened', at: Date.now() };
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const make = () => createRunner({} as SendDeps, async () => ({ kind: 'sent' }));

  beforeEach(() => {
    session = {};
    local = { [STAGES_KEY]: { r1: stage } };
    sent = [];
    closeReply = { ok: true, wasOpen: true };
    dayVisits = [];
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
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
        query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/cal', active: true }],
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          return m.type === 'CLOSE_APPT_DIALOG' ? closeReply : { ok: true, appointments: dayVisits, areas: null };
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const stages = () => local[STAGES_KEY] as Record<string, unknown>;

  it('clears the stage when nothing was saved in Eyefinity', async () => {
    await make().stop('r1');
    expect(sent).toEqual(['CLOSE_APPT_DIALOG', 'READ_DAY']);
    expect(stages().r1).toBeUndefined();
    expect(stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Stopped') });
    expect(stored().busy).toBeNull();
  });

  it('keeps a saved visit as filled and does not clear it', async () => {
    dayVisits = [visit];
    await make().stop('r1');
    expect(stages().r1).toMatchObject({ step: 'filled' });
    expect(stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('was not stopped') });
  });

  it('leaves the stage alone when the dialog will not close', async () => {
    closeReply = { ok: false, error: 'Could not find Eyefinity\'s Cancel.' };
    await make().stop('r1');
    expect(sent).toEqual(['CLOSE_APPT_DIALOG']);
    expect(stages().r1).toEqual(stage);
    expect(stored().notes.r1).toEqual({ kind: 'error', text: 'Could not find Eyefinity\'s Cancel.' });
  });

  it('refuses while a task is running', async () => {
    const runner = make();
    let release!: () => void;
    listPending.mockImplementationOnce(() => new Promise((r) => (release = () => r([]))));
    await runner.enqueue('other');
    await settle();
    await expect(runner.stop('r1')).rejects.toThrow(/busy/);
    expect(stages().r1).toEqual(stage);
    release();
    await settle();
  });
});

describe('runner save, the calendar decides', () => {
  /** Lets a test look at what is on disk at the moment Save is clicked. */
  const saveHook: { onPress?: () => void } = {};
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let saveReply: unknown;
  let scheduleReply: unknown;
  let slotOpen: boolean;
  let readDay: (n: number) => unknown;
  let reads: number;

  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee' },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const visit = { appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '09:00', status: [] };
  // The visit is on the calendar once Save was pressed, or when an earlier run already pressed it (a 'filled' stage).
  const found = () =>
    sent.includes('PRESS_SAVE') || (local[STAGES_KEY] as Record<string, { step?: string }>)?.r1?.step === 'filled'
      ? { ok: true, appointments: [visit], areas: null }
      : { ok: true, appointments: [], areas: null };
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const stillOpen = { ok: false, pressed: true, error: 'Save was pressed but the form is still open. Fix it in Eyefinity and click Save yourself.' };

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
    saveReply = { ok: true };
    scheduleReply = { ok: true };
    slotOpen = true;
    reads = 0;
    readDay = found;
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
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
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } };
            case 'READ_APPT_SLOT': return { ok: true, open: slotOpen, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
            case 'APPLY_FILL': return { ok: true, report: { results: [], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '9:00 AM' };
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE': saveHook.onPress?.(); return saveReply;
            case 'PRESS_SCHEDULE': return scheduleReply;
            case 'READ_DAY': return readDay(++reads);
            case 'CLOSE_APPT_DIALOG': return { ok: true, wasOpen: true };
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

  it('marks the visit scheduled and closes the left-over dialog when Save reported a form still open', async () => {
    saveReply = stillOpen;
    await run();
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(sent).toContain('CLOSE_APPT_DIALOG');
    expect(stored().notes.r1).toBeUndefined();
  });

  const stage = () => (local[STAGES_KEY] as Record<string, { pressing?: number; savedAt?: number; step?: string }>).r1;
  const nothing = () => ({ ok: true, appointments: [], areas: null });
  /** A run that was stopped between pressing Save and hearing back: only what is on disk is left. */
  const stoppedMidSave = () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now(), slot: request.appointment, pressing: Date.now() } };
  };

  it('writes down that it is about to press Save before the click, and replaces that with the answer', async () => {
    let atClick: number | undefined;
    Object.defineProperty(saveHook, 'onPress', { value: () => (atClick = stage()?.pressing), configurable: true });
    saveReply = stillOpen;
    readDay = nothing;
    await run();
    expect(atClick).toEqual(expect.any(Number));
    expect(stage()).toMatchObject({ savedAt: expect.any(Number) });
    expect(stage()?.pressing).toBeUndefined();
  });

  it.each([
    ['never clicked', { ok: false, pressed: false, error: 'Save was not found.' }],
    ['refused with a warning', { ok: false, pressed: true, blocked: true, error: 'Eyefinity shows a warning.' }],
  ])('clears the mark when Save was %s, so a later run may book again', async (_, reply) => {
    saveReply = reply;
    readDay = nothing;
    await run();
    expect(stage()?.step).toBe('filled');
    expect(stage()?.pressing).toBeUndefined();
    expect(stage()?.savedAt).toBeUndefined();
  });

  it.each([[true], [false]])('after a restart with no answer and no visit, stops for a person and books nothing (dialog open: %s)', async (open) => {
    stoppedMidSave();
    slotOpen = open;
    readDay = nothing;
    await run();
    expect(sent).not.toContain('PRESS_SAVE');
    expect(sent).not.toContain('OPEN_SLOT');
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('stopped while pressing Save') });
    expect(stored().retries.r1).toBeUndefined();
    expect(markRequestScheduled).not.toHaveBeenCalled();
  });

  it('after a restart with no answer, reports the visit when the calendar has it', async () => {
    stoppedMidSave();
    slotOpen = false;
    readDay = () => ({ ok: true, appointments: [visit], areas: null });
    await run();
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(sent).not.toContain('PRESS_SAVE');
  });

  it('presses Schedule appointment once more when the dialog stayed and the calendar shows no visit, then finds the visit', async () => {
    saveReply = { ok: false, pressed: true, error: 'Save was pressed but Eyefinity is still showing its Appointment Validation dialog.' };
    readDay = () => (sent.includes('PRESS_SCHEDULE') ? found() : { ok: true, appointments: [], areas: null });
    await run();
    expect(sent.filter((t) => t === 'PRESS_SCHEDULE')).toHaveLength(1);
    expect(sent.filter((t) => t === 'PRESS_SAVE')).toHaveLength(1);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(sent).toContain('CLOSE_APPT_DIALOG');
    expect(stored().notes.r1).toBeUndefined();
  });

  it('stops with the original error, and reads the calendar no more, when the dialog is gone at the retry', async () => {
    saveReply = { ok: false, pressed: true, error: 'Save was pressed but Eyefinity is still showing its Appointment Validation dialog.' };
    scheduleReply = { ok: false, pressed: false, error: 'Eyefinity is not showing its Appointment Validation dialog.' };
    let readsAfter = 0;
    readDay = () => {
      if (sent.includes('PRESS_SCHEDULE')) readsAfter++;
      return { ok: true, appointments: [], areas: null };
    };
    await run();
    expect(sent.filter((t) => t === 'PRESS_SCHEDULE')).toHaveLength(1);
    expect(readsAfter).toBe(0);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('still showing its Appointment Validation dialog') });
  });

  it('never presses Schedule appointment again when no calendar read worked (the visit may be saved)', async () => {
    saveReply = { ok: false, pressed: true, error: 'Save was pressed but Eyefinity is still showing its Appointment Validation dialog.' };
    readDay = () => ({ ok: false, error: 'The calendar is not loaded.' });
    await run();
    expect(sent).not.toContain('PRESS_SCHEDULE');
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'error' });
  });

  it('records the Confirmation Status the calendar shows when an earlier run saved the visit', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
    readDay = () => ({ ok: true, appointments: [{ ...visit, confirmed: true }], areas: null });
    await run();
    expect(sent).not.toContain('PRESS_SAVE');
    expect(markRequestScheduled).toHaveBeenCalledWith('r1', 'v9', request.appointment, expect.anything(), 'confirmed');
  });

  it('records the Confirmation Status the calendar shows for a new booking, not the label ChartFill ticked', async () => {
    readDay = () => ({ ok: true, appointments: sent.includes('PRESS_SAVE') ? [{ ...visit, confirmed: true }] : [], areas: null });
    await run(); // the request wants Not Confirmed (no confirmation), the calendar says Confirmed
    expect(sent).toContain('SET_CONFIRMATION');
    expect(markRequestScheduled).toHaveBeenCalledWith('r1', 'v9', request.appointment, expect.anything(), 'confirmed');
  });

  it('falls back to the label ChartFill ticked when the calendar does not say', async () => {
    listPending.mockResolvedValue([{ ...request, confirmation: 'confirmed' }]);
    await run(); // `found` has no `confirmed` flag
    expect(markRequestScheduled).toHaveBeenCalledWith('r1', 'v9', request.appointment, expect.anything(), 'confirmed');
  });

  it('never presses Schedule appointment when Save worked', async () => {
    await run();
    expect(sent).not.toContain('PRESS_SCHEDULE');
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
  });

  it('retries a calendar read that fails', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'opened', at: Date.now() } }; // the slot was opened by ChartFill: no read before Save
    readDay = (n) => {
      if (n === 1) throw new Error('A dialog is open in Eyefinity. Close it first.');
      return n === 2 ? { ok: false, error: 'The calendar is not loaded.' } : found();
    };
    await run();
    expect(reads).toBe(3);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
  });

  it('does not read the calendar when a warning is waiting for a person', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'opened', at: Date.now() } }; // the slot was opened by ChartFill: no read before Save
    saveReply = { ok: false, pressed: true, blocked: true, error: 'Eyefinity warns: Provider unavailable. Review it in Eyefinity and choose yourself.' };
    await run();
    expect(reads).toBe(0);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('Eyefinity warns') });
    expect((session[RUN_LOG_KEY] as { outcome: string }[])[0]).toMatchObject({ id: 'r1', outcome: 'error' });
  });

  it('never writes the run log to storage.local', async () => {
    saveReply = { ok: false, pressed: true, blocked: true, error: 'Eyefinity warns: Provider unavailable. Review it in Eyefinity and choose yourself.' };
    await run();
    expect(local[RUN_LOG_KEY]).toBeUndefined();
  });

  it('says so when Save worked but the visit never shows on the calendar', async () => {
    readDay = () => ({ ok: true, appointments: [], areas: null });
    await run();
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Saved, but not on') });
  });

  it('never presses Save again when the stage is filled and the dialog is still open, once the automatic rebooks are used up', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now(), rebooks: 2 } };
    readDay = () => ({ ok: true, appointments: [], areas: null });
    await run();
    expect(sent).not.toContain('PRESS_SAVE');
    expect(sent).not.toContain('APPLY_FILL');
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'refill' });
  });

  it('marks a filled visit scheduled from the calendar, without Save, when the dialog is still open', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
    await run();
    expect(sent).not.toContain('PRESS_SAVE');
    expect(sent).toContain('CLOSE_APPT_DIALOG');
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(stored().notes.r1).toBeUndefined();
  });
});

describe('runner save, edge cases', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];

  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee' },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const stillOpen = { ok: false, pressed: true, error: 'Save was pressed but the form is still open. Fix it in Eyefinity and click Save yourself.' };
  const count = (type: string) => sent.filter((t) => t === type).length;
  let hook: (type: string) => void;
  let confirmationOk: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    local = {};
    sent = [];
    hook = () => undefined;
    confirmationOk = true;
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: {
          // A real read takes time: the value is taken when the read starts, as storage does.
          get: (k: string) => {
            const v = local[k];
            return new Promise((r) => setTimeout(() => r({ [k]: v }), 20));
          },
          set: async (items: Record<string, unknown>) => void Object.assign(local, items),
        },
      },
      tabs: {
        query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/x', active: true }],
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          hook(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } };
            case 'READ_APPT_SLOT': return { ok: true, open: true, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
            case 'APPLY_FILL': return { ok: true, report: { results: [], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '9:00 AM' };
            case 'SET_CONFIRMATION': return confirmationOk ? { ok: true } : { ok: false, error: 'No confirmation box.' };
            case 'PRESS_SAVE': return stillOpen;
            case 'PRESS_SCHEDULE': return { ok: false, pressed: false, error: 'Eyefinity is not showing its Appointment Validation dialog.' };
            case 'OPEN_SLOT': return { ok: true };
            case 'READ_DAY': return { ok: true, appointments: [], areas: null };
            case 'CLOSE_APPT_DIALOG': return { ok: true, wasOpen: true };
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

  it('presses Save once, ever: Save leaves the form open and the visit is never found; later runs never book it again', async () => {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    const again = async () => {
      await runner.enqueue('r1');
      await vi.advanceTimersByTimeAsync(60_000);
    };
    await again();
    expect(count('PRESS_SAVE')).toBe(1);
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('still open') });
    // Eyefinity can save and still leave its form showing: the visit may show late, so it is never booked again by itself.
    await again();
    await again();
    expect(count('PRESS_SAVE')).toBe(1);
    expect(count('OPEN_SLOT')).toBe(0);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Eyefinity accepted the save') });
  });

  it('presses no Save when the background restarts in the middle of a Save and the dialog is still open', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now(), rebooks: 2 } };
    session[RUN_STATE_KEY] = { queue: [], busy: { id: 'r1', step: 'Saving in Eyefinity…' }, notes: {}, reports: {}, watching: null, lastSync: null, syncWait: null };
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' })); // the restarted background: nothing in memory
    runner.resume();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listPending).toHaveBeenCalled(); // the interrupted request did run again
    expect(count('PRESS_SAVE')).toBe(0);
    expect(count('APPLY_FILL')).toBe(0);
    expect(count('SET_CONFIRMATION')).toBe(0);
    expect((local[STAGES_KEY] as Record<string, unknown>).r1).toMatchObject({ step: 'filled' });
    expect(stored().notes.r1).toMatchObject({ kind: 'refill' });
  });

  it("keeps a stage written while another request's stage is being cleared (refill)", async () => {
    const other = { ...request, id: 'r2' };
    listPending.mockResolvedValue([other]);
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
    confirmationOk = false; // the run ends right after it writes its filled stage
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    // While r2's filled stage is being written (its reads take 20 ms each), the desk presses Fill again on r1.
    hook = (type) => {
      if (type === 'APPLY_FILL') setTimeout(() => void runner.enqueue('r1', { refill: true }), 30);
    };
    await runner.enqueue('r2');
    await vi.advanceTimersByTimeAsync(60_000);
    const stages = local[STAGES_KEY] as Record<string, { step: string }>;
    expect(stages.r2?.step).toBe('filled');
    expect(stages.r1).toBeUndefined();
  });
});

describe('runner new patient, the stage remembers', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let formOpen: boolean;

  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1980-01-02', details: { birthSex: 'female' } },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const stages = () => local[STAGES_KEY] as Record<string, { step: string }>;

  async function run() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    local = { [STAGES_KEY]: { r1: { before: [], step: 'patient', at: Date.now() } } };
    sent = [];
    formOpen = true;
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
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
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return formOpen ? { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } } : { ok: false, error: 'No form.' };
            case 'READ_APPT_SLOT': return { ok: true, open: true, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
            case 'READ_DAY': return { ok: true, appointments: [], areas: null };
            case 'OPEN_SLOT': formOpen = true; return { ok: true };
            case 'CLICK_NEW_PATIENT': return { ok: false, error: 'Clicked + Patient.' };
            case 'APPLY_FILL': return { ok: true, report: { results: [{ status: 'notReady' }], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '9:00 AM' };
            case 'CLICK_SEARCH': return { ok: true, found: 0, rows: [] };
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

  it('does not click + Patient again when the stored stage is patient', async () => {
    await run();
    expect(sent).not.toContain('CLICK_NEW_PATIENT');
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('was not saved') });
  });

  it('keeps the patient stage when the slot is opened again', async () => {
    formOpen = false;
    await run();
    expect(sent).toContain('OPEN_SLOT');
    expect(sent).not.toContain('CLICK_NEW_PATIENT');
    expect(stages().r1?.step).toBe('patient');
  });
});

describe('runner new patient, the watch keeps the claim', () => {
  let session: Record<string, unknown>;
  const request = {
    id: 'r1',
    status: 'approved',
    patient: {
      firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1980-01-02', phone: '5551234567', email: 'a@b.c',
      details: { birthSex: 'female', middleInitial: '', suffix: '', preferredName: '', addressLine2: '', phoneType: 'Cell' },
    },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const stored = () => session[RUN_STATE_KEY] as RunState;

  async function intoTheWatch() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(5_000);
    return runner;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    vi.mocked(claimRequest).mockReset();
    vi.mocked(claimRequest).mockResolvedValue(undefined);
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: { get: async () => ({}), set: async () => undefined },
      },
      tabs: {
        query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/x', active: true }],
        sendMessage: async (_id: number, m: { type: string }) => {
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return { ok: true, request: { formType: 'newPatientForm', captureId: 'c' } };
            case 'APPLY_FILL': return { ok: true, report: { results: [], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '9:00 AM' };
            case 'PRESS_SAVE': return { ok: false, error: 'Not saved.' };
            case 'READ_DAY': return { ok: true, appointments: [], areas: null };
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

  it('renews the claim every minute while waiting on the new-patient form', async () => {
    await intoTheWatch();
    expect(claimRequest).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(claimRequest).toHaveBeenCalledTimes(2);
    expect(vi.mocked(claimRequest).mock.calls[1]![1]).toBe('c1');
  });

  it('stops the watch when a renewal is refused', async () => {
    await intoTheWatch();
    vi.mocked(claimRequest).mockRejectedValue(new ClaimRefusedError('Another computer is booking this one.'));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(stored().watching).toBeNull();
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: 'Another computer is booking this one.' });
    expect(listPending).toHaveBeenCalledTimes(1); // not queued again
  });

  it('starts the next queued booking when a renewal is refused', async () => {
    listPending.mockResolvedValue([request, { ...request, id: 'r2' }]);
    const runner = await intoTheWatch();
    await runner.enqueue('r2'); // waits: the watch holds the queue
    await vi.advanceTimersByTimeAsync(1_000);
    expect(listPending).toHaveBeenCalledTimes(1);
    vi.mocked(claimRequest).mockRejectedValue(new ClaimRefusedError('Another computer is booking this one.'));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(listPending).toHaveBeenCalledTimes(2);
  });

  it('replaces the note when the ten minutes run out, so it no longer says ChartFill fills the appointment', async () => {
    await intoTheWatch();
    expect(stored().notes.r1!.text).toContain('ChartFill then fills the appointment.');
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000);
    expect(stored().watching).toBeNull();
    expect(stored().notes.r1).toEqual({ kind: 'info', text: 'ChartFill stopped waiting for the new-patient form. Save it in Eyefinity, then press Continue.' });
  });

  it('ignores a network failure on renewal and tries again', async () => {
    await intoTheWatch();
    // What call() really throws for a network failure or timeout.
    vi.mocked(claimRequest).mockRejectedValueOnce(new SendAppointmentsError('Could not reach the appointments service at x.'));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(stored().watching).not.toBeNull();
  });

  it('queues the request once when a slow renewal overlaps the form closing', async () => {
    await intoTheWatch();
    let release!: () => void;
    vi.mocked(claimRequest).mockImplementationOnce(() => new Promise<void>((res) => (release = res)));
    await vi.advanceTimersByTimeAsync(60_000); // the renewal starts and hangs
    (browser.tabs as { sendMessage: unknown }).sendMessage = async () => ({ ok: true, request: { formType: 'other' } });
    await vi.advanceTimersByTimeAsync(5_000); // form closed while the renewal waits
    release();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listPending).toHaveBeenCalledTimes(2); // one run after the patient form, not two
  });
});

describe('runner safeguards against a false or double booking', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let reads: { whileDialogOpen?: boolean; switchProvider?: boolean }[];
  let formOpen: boolean;
  let day: () => unknown;
  let report: unknown;
  let list: unknown[];
  let formDuration: string;

  const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' };
  const request = { id: 'r1', status: 'approved', patient: { firstName: 'Ann', lastName: 'Lee' }, appointment: slot };
  const visit = (id: string, startTime = '09:00') => ({ appointmentId: id, patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime, status: [] });
  const ok = (...v: unknown[]) => ({ ok: true, appointments: v, areas: null });
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const stage = () => (local[STAGES_KEY] as Record<string, Record<string, unknown>> | undefined)?.r1;
  const savePressed = () => sent.includes('PRESS_SAVE');
  const emptyReport = { results: [], noData: [], notBound: [], labels: {} };

  async function run() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
    return runner;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    local = {};
    sent = [];
    reads = [];
    formOpen = true;
    formDuration = '30 min.';
    day = () => ok();
    report = emptyReport;
    list = [request];
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockImplementation(async () => list);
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
        sendMessage: async (_id: number, m: { type: string; whileDialogOpen?: boolean; switchProvider?: boolean }) => {
          sent.push(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return formOpen ? { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } } : { ok: false, error: 'No form.' };
            case 'READ_APPT_SLOT': return { ok: true, open: formOpen, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
            case 'APPLY_FILL': return { ok: true, report };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: formDuration, durationValue: formDuration, time: '9:00 AM' };
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE': return { ok: true };
            case 'CLOSE_APPT_DIALOG': return { ok: true, wasOpen: true };
            case 'OPEN_SLOT': return { ok: true };
            case 'READ_DAY': reads.push(m); return day();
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

  describe('A: the visits the patient had before Save', () => {
    it('notes them first when the form was opened by hand, so an old visit is not taken for the new one', async () => {
      day = () => (savePressed() ? ok(visit('old', '08:00'), visit('v9')) : ok(visit('old', '08:00')));
      await run();
      expect(reads[0]).toMatchObject({ whileDialogOpen: true, switchProvider: false });
      expect(markRequestScheduled).toHaveBeenCalledTimes(1);
      expect(vi.mocked(markRequestScheduled).mock.calls[0]![1]).toBe('v9');
    });

    it('does not report the old visit when no new one appears', async () => {
      day = () => ok(visit('old', '09:00'));
      await run();
      expect(markRequestScheduled).not.toHaveBeenCalled();
    });

    it('stops without pressing Save when the day cannot be read', async () => {
      day = () => ({ ok: false, error: 'The calendar is not loaded.' });
      await run();
      expect(savePressed()).toBe(false);
      expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('close the dialog') });
      expect(stored().notes.r1!.text).toContain('Continue');
    });

    it('notes them too before the patient form is saved, when no stage is recorded', async () => {
      list = [{ ...request, patient: { ...request.patient, dateOfBirth: '1980-01-02', phone: '5551234567', email: 'a@b.c', details: { birthSex: 'female', middleInitial: '', suffix: '', preferredName: '', addressLine2: '', phoneType: 'mobile' } } }];
      report = { results: [{ key: 'newPatient.lastName', status: 'filled' }], noData: [], notBound: [], labels: {} };
      formOpen = true;
      (browser.tabs as { sendMessage: unknown }).sendMessage = async (_id: number, m: { type: string; whileDialogOpen?: boolean }) => {
        sent.push(m.type);
        switch (m.type) {
          case 'CAPTURE_SCHEMA': return { ok: true, request: { formType: 'newPatientForm', captureId: 'c' } };
          case 'APPLY_FILL': return { ok: true, report };
          case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: formDuration, durationValue: formDuration, time: '9:00 AM' };
          case 'PRESS_SAVE': return { ok: false, error: 'Not saved.' };
          case 'READ_DAY': reads.push(m); return ok(visit('old', '08:00'));
        }
        return undefined;
      };
      await run();
      expect(stage()?.before).toEqual(['old']);
    });
  });

  describe('B: a visit at the same time with nothing recorded', () => {
    beforeEach(() => {
      formOpen = false;
      day = () => ok(visit('phone'));
    });

    it('is not reported on its own, and asks the operator', async () => {
      await run();
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(sent).not.toContain('OPEN_SLOT');
      expect(stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Eyefinity already has Ann Lee at 9:00 AM on') });
      expect(stored().notes.r1!.text).toContain("press Confirm it's saved");
    });

    it("is reported when the operator presses Confirm it's saved", async () => {
      const runner = await run();
      expect(nextLabel(request as never, stage() as never)).toBe("Confirm it's saved");
      await runner.enqueue('r1');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(markRequestScheduled).toHaveBeenCalledTimes(1);
      expect(vi.mocked(markRequestScheduled).mock.calls[0]![1]).toBe('phone');
      expect(stage()).toBeUndefined();
    });

    it('is not reported once that visit is gone, whatever the operator pressed', async () => {
      const runner = await run();
      day = () => ok();
      await runner.enqueue('r1');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(sent).not.toContain('OPEN_SLOT');
    });
  });

  describe('C: the slot that was filled', () => {
    const filled = { before: [], step: 'filled', at: Date.now(), slot };
    const changed = { ...request, appointment: { ...slot, startTime: '10:00', endTime: '10:30' } };

    it('records the slot, and a snapshot of the request, when it is filled', async () => {
      await run();
      expect(markRequestScheduled).not.toHaveBeenCalled(); // the visit is not on the calendar: the stage stays
      expect(stage()).toMatchObject({ step: 'filled', slot });
      expect((session[STAGE_REQUESTS_KEY] as Record<string, unknown>).r1).toMatchObject({ id: 'r1', appointment: slot }); // the patient part is kept in memory only
    });

    it('reports the visit at the slot that was filled, not the slot the request has now (dialog gone)', async () => {
      local[STAGES_KEY] = { r1: filled };
      list = [changed];
      formOpen = false;
      day = () => ok(visit('v9', '09:00'));
      await run();
      expect(sent).not.toContain('OPEN_SLOT');
      expect(markRequestScheduled).toHaveBeenCalledWith('r1', 'v9', slot, expect.anything(), undefined);
    });

    it('reports the visit at the slot that was filled when the dialog is still open', async () => {
      local[STAGES_KEY] = { r1: filled };
      list = [changed];
      day = () => ok(visit('v9', '09:00'));
      await run();
      expect(markRequestScheduled).toHaveBeenCalledWith('r1', 'v9', slot, expect.anything(), undefined);
    });
  });

  describe('D: the request is gone from the list', () => {
    const snapshot = { id: 'r1', patient: { firstName: 'Ann', lastName: 'Lee' }, appointment: slot };
    beforeEach(() => {
      list = [];
      formOpen = false;
    });

    it('reports a visit ChartFill saved, so the service can turn it into a cancel task', async () => {
      local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now(), slot } };
      session[STAGE_REQUESTS_KEY] = { r1: snapshot };
      day = () => ok(visit('v9'));
      await run();
      expect(markRequestScheduled).toHaveBeenCalledTimes(1);
      expect(vi.mocked(markRequestScheduled).mock.calls[0]!.slice(0, 3)).toEqual(['r1', 'v9', slot]);
      expect(stage()).toBeUndefined();
    });

    it('clears the stage when the visit is not on the calendar', async () => {
      local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now(), slot } };
      session[STAGE_REQUESTS_KEY] = { r1: snapshot };
      await run();
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(stage()).toBeUndefined();
      expect((session[STAGE_REQUESTS_KEY] as Record<string, unknown>).r1).toBeUndefined();
      expect(stored().notes.r1).toBeUndefined();
    });

    it('reads nothing when there is no filled stage', async () => {
      await run();
      expect(sent).toEqual([]);
      expect(markRequestScheduled).not.toHaveBeenCalled();
    });
  });

  it('keeps the patient out of storage.local: the stage on disk holds ids, the slot and times only', async () => {
    report = { results: [{ key: 'appointment.duration', label: 'Duration', status: 'kept', value: '45 min.' }], noData: [], notBound: [], labels: {} };
    await run();
    expect(stage()).toMatchObject({ step: 'filled' });
    expect(JSON.stringify(local)).not.toContain(request.patient.lastName);
    expect((session[STAGE_REQUESTS_KEY] as Record<string, { patient: { lastName: string } }>).r1!.patient.lastName).toBe(request.patient.lastName);
  });

  describe('E: Save only when every field filled', () => {
    const fieldReport = (key: string, status: string, value?: string) => ({ results: [{ key, label: key, status, value }], noData: [], notBound: [], labels: {} });

    it('does not press Save when Duration comes back kept and the form still shows another length', async () => {
      report = fieldReport('appointment.duration', 'kept', '20 min.');
      formDuration = '20 min.'; // Eyefinity's own default stays, whatever is written
      await run();
      expect(savePressed()).toBe(false);
      expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringMatching(/Duration.*20 min\..*30 min\./) });
      expect(stage()).toMatchObject({ step: 'filled' });
    });

    it.each([
      ['appointment.startTime', 'invalid', '', 'Time'],
      ['appointment.type', 'notFound', undefined, 'Service type'],
    ])('does not press Save when %s comes back %s', async (key, status, value, title) => {
      report = fieldReport(key, status, value);
      await run();
      expect(savePressed()).toBe(false);
      const text = stored().notes.r1!.text;
      expect(stored().notes.r1!.kind).toBe('error');
      expect(text).toContain(title);
      if (value) expect(text).toContain(value);
      expect(text).toContain("Confirm it's saved");
      expect(stage()).toMatchObject({ step: 'filled' });
    });

    it('presses Save when the field is already right or was filled', async () => {
      report = fieldReport('appointment.duration', 'unchanged');
      await run();
      expect(savePressed()).toBe(true);
    });

    it('does not press Save when Eyefinity offers no such length', async () => {
      list = [{ ...request, appointment: { ...slot, endTime: '09:07' } }];
      await run();
      expect(savePressed()).toBe(false);
      expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('Duration') });
    });
  });
});

describe("runner move and cancel checks look beyond the request's slot", () => {
  let session: Record<string, unknown>;
  let sent: { type: string; [k: string]: unknown }[];
  let day: unknown[];
  let find: unknown;
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-17', startTime: '10:00', endTime: '10:30' };
  const patient = { firstName: 'Ann', lastName: 'Lee' };
  const cancel = { id: 'r1', status: 'cancel_in_ehr', externalAppointmentId: 'v1', patient, appointment: slot };
  const move = { id: 'r1', status: 'move_in_ehr', externalAppointmentId: 'v1', patient, appointment: slot, previousAppointment: { ...slot, date: '2026-12-16' } };
  const visit = (appointmentId: string) => ({ appointmentId, patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-17', startTime: '10:00', status: [] });
  const finds = () => sent.filter((m) => m.type === 'FIND_VISIT');

  async function run() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(5_000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T15:00:00Z'));
    session = {};
    sent = [];
    day = [];
    find = { ok: true, found: null };
    vi.mocked(markRequestCancelled).mockReset();
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: { get: async () => ({}), set: async () => undefined },
      },
      tabs: {
        query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/x', active: true }],
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m);
          if (m.type === 'READ_DAY') return { ok: true, appointments: day, areas: null };
          if (m.type === 'FIND_VISIT') return find;
          return undefined;
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe("Confirm it's cancelled", () => {
    beforeEach(() => listPending.mockResolvedValue([cancel]));

    it('looks for the visit by id from the request day to 90 days on, over every provider', async () => {
      await run();
      expect(finds()).toEqual([{ type: 'FIND_VISIT', appointmentId: 'v1', from: '2026-12-15', to: '2027-03-17' }]);
      expect(markRequestCancelled).toHaveBeenCalledTimes(1);
    });

    it('starts at the request day when that is before today', async () => {
      listPending.mockResolvedValue([{ ...cancel, appointment: { ...slot, date: '2026-12-10' } }]);
      await run();
      expect(finds()[0]).toMatchObject({ from: '2026-12-10', to: '2027-03-15' });
    });

    it('ends 90 days after the request day when that is after today', async () => {
      listPending.mockResolvedValue([{ ...cancel, appointment: { ...slot, date: '2026-12-20' } }]);
      await run();
      expect(finds()[0]).toMatchObject({ from: '2026-12-15', to: '2027-03-20' });
    });

    it('does not report it cancelled when the visit was moved to another day or provider', async () => {
      find = { ok: true, found: { date: '2026-12-22', startTime: '14:30', resourceId: '9' } };
      await run();
      expect(markRequestCancelled).not.toHaveBeenCalled();
      expect(stored().notes.r1).toEqual({
        kind: 'error',
        text: "This visit is still in Eyefinity on Tue, Dec 22 at 2:30 PM. Cancel it there, then press Confirm it's cancelled.",
      });
    });

    it('never reports it cancelled when the read failed', async () => {
      find = { ok: false, error: 'Eyefinity did not send the calendar.' };
      await run();
      expect(markRequestCancelled).not.toHaveBeenCalled();
      expect(stored().notes.r1).toMatchObject({ kind: 'error' });
      expect(stored().notes.r1!.text).toContain('Eyefinity did not send the calendar.');
    });

    it('does not look further while the visit is still on its own day', async () => {
      day = [visit('v1')];
      await run();
      expect(finds()).toEqual([]);
      expect(markRequestCancelled).not.toHaveBeenCalled();
    });
  });

  describe("Confirm it's moved", () => {
    beforeEach(() => listPending.mockResolvedValue([move]));

    it('checks nothing more when the visit at the new slot is the same one', async () => {
      day = [visit('v1')];
      await run();
      expect(finds()).toEqual([]);
      expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    });
  });
});

describe('runner renews the claim of a booking it holds', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee' },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const minutesAgo = (m: number) => Date.now() - m * 60_000;
  const stage = (step: string, at: number) => ({ before: [], step, at });

  beforeEach(() => {
    session = {};
    local = {};
    vi.mocked(claimRequest).mockReset();
    vi.mocked(claimRequest).mockResolvedValue(undefined);
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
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
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const renew = () => createRunner({} as SendDeps, async () => ({ kind: 'sent' })).renewHeldClaims();

  it.each(['opened', 'patient', 'filled'])('renews a %s stage of the last half hour', async (step) => {
    local[STAGES_KEY] = { r1: stage(step, minutesAgo(12)) };
    await renew();
    expect(claimRequest).toHaveBeenCalledTimes(1);
    expect(vi.mocked(claimRequest).mock.calls[0]!.slice(0, 2)).toEqual(['r1', 'c1']);
  });

  it('lets a stage older than 30 minutes go', async () => {
    local[STAGES_KEY] = { r1: stage('filled', minutesAgo(31)) };
    await renew();
    expect(claimRequest).not.toHaveBeenCalled();
  });

  it('does nothing without a stage', async () => {
    await renew();
    expect(claimRequest).not.toHaveBeenCalled();
  });

  it('skips a request the queue is working on: its run claims it', async () => {
    local[STAGES_KEY] = { r1: stage('opened', minutesAgo(1)) };
    listPending.mockImplementation(() => new Promise(() => undefined)); // the run hangs: r1 stays busy
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await settle();
    await runner.renewHeldClaims();
    expect(claimRequest).not.toHaveBeenCalled();
  });

  it('puts a refusal in the note, with the warning about a duplicate', async () => {
    local[STAGES_KEY] = { r1: stage('filled', minutesAgo(5)) };
    vi.mocked(claimRequest).mockRejectedValue(new ClaimRefusedError('Another computer is booking this one.'));
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.renewHeldClaims();
    expect(stored().notes.r1).toEqual({
      kind: 'error',
      text: 'ChartFill could not keep this booking: another computer took it, or it changed in the web app. Check Eyefinity for a duplicate, then press Continue.',
    });
  });

  it('ignores any other failure: the next minute tries again', async () => {
    local[STAGES_KEY] = { r1: stage('filled', minutesAgo(5)) };
    vi.mocked(claimRequest).mockRejectedValue(new SendAppointmentsError('Could not reach the appointments service at x.'));
    await renew();
    expect(stored()?.notes?.r1).toBeUndefined();
  });
});

describe('runner retries a slot that could not be opened', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let formOpen: boolean;
  let openReply: () => unknown;
  let day: () => unknown;

  const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' };
  const request = { id: 'r1', status: 'approved', patient: { firstName: 'Ann', lastName: 'Lee' }, appointment: slot };
  const visit = { appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '09:00', status: [] };
  const notReady = () => ({ ok: false, error: 'A dialog is already open. Close it first.', retry: true });
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const opens = () => sent.filter((t) => t === 'OPEN_SLOT').length;
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  let runner: ReturnType<typeof createRunner>;

  beforeEach(async () => {
    vi.useFakeTimers();
    session = {};
    local = {};
    sent = [];
    formOpen = false;
    openReply = notReady;
    day = () => ({ ok: true, appointments: [], areas: null });
    vi.mocked(markRequestScheduled).mockReset();
    vi.mocked(claimRequest).mockReset();
    vi.mocked(claimRequest).mockResolvedValue(undefined);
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
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return formOpen ? { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } } : { ok: false, error: 'No form.' };
            case 'READ_APPT_SLOT': return { ok: true, open: formOpen, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
            case 'APPLY_FILL': return { ok: true, report: { results: [], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '9:00 AM' };
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE': return { ok: true };
            case 'CLOSE_APPT_DIALOG': return { ok: true, wasOpen: true };
            case 'OPEN_SLOT': {
              const reply = openReply() as { ok: boolean };
              if (reply.ok) formOpen = true;
              return reply;
            }
            case 'READ_DAY': return day();
          }
          return undefined;
        },
      },
    });
    runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await later(50);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps no note, plans the next try and says ChartFill is working on it', async () => {
    expect(stored().notes.r1).toBeUndefined();
    expect(stored().retries.r1).toMatchObject({ count: 1, text: 'A dialog is already open. Close it first.' });
    expect(await runner.status('r1')).toMatchObject({ state: 'working', text: expect.stringContaining('try again by itself'), retryAt: stored().retries.r1!.at });
  });

  it('does nothing before the time, then runs again and finishes when the slot opens', async () => {
    openReply = () => ({ ok: true });
    day = () => ({ ok: true, appointments: sent.includes('PRESS_SAVE') ? [visit] : [], areas: null });
    await later(30_000);
    await runner.retryDue();
    await later(50);
    expect(opens()).toBe(1);
    await later(30_000);
    await runner.retryDue();
    await later(60_000);
    expect(opens()).toBe(2);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(stored().retries.r1).toBeUndefined();
  });

  it('stops after the fourth failure with a note that says how many times it tried', async () => {
    for (const wait of [60_000, 120_000, 300_000]) {
      await later(wait);
      await runner.retryDue();
      await later(50);
    }
    expect(opens()).toBe(4);
    expect(stored().retries.r1).toBeUndefined();
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('ChartFill tried 4 times') });
    expect(await runner.status('r1')).toMatchObject({ state: 'stopped' });
  });

  it('stops at once, with the note, when the failure is not marked as retryable', async () => {
    await runner.enqueue('r1'); // a person starts it again, with a failure that is not retryable
    openReply = () => ({ ok: false, error: 'It is closed.' });
    await later(50);
    expect(stored().retries.r1).toBeUndefined();
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: 'It is closed.' });
  });

  it('does not open a second slot when the visit is already on the calendar at the retry', async () => {
    day = () => ({ ok: true, appointments: [visit], areas: null });
    await later(60_000);
    await runner.retryDue();
    await later(50);
    expect(opens()).toBe(1);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(stored().retries.r1).toBeUndefined();
  });

  it('starts the count again when a person runs it', async () => {
    await later(60_000);
    await runner.retryDue();
    await later(50);
    expect(stored().retries.r1!.count).toBe(2);
    await runner.enqueue('r1');
    await later(50);
    expect(stored().retries.r1!.count).toBe(1);
  });
});

describe('runner sync, a page still loading is not a failure at first', () => {
  let session: Record<string, unknown>;
  let outcome: SyncOutcome;
  let calls: number;
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const transient: SyncOutcome = { kind: 'failed', transient: true, text: 'The Eyefinity page is not answering. Reload it (F5).' };
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  let runner: ReturnType<typeof createRunner>;

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    calls = 0;
    outcome = transient;
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: { get: async () => ({}), set: async () => undefined },
      },
    });
    runner = createRunner({} as SendDeps, async () => {
      calls++;
      return outcome;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('the first one in a row is a wait, with one more try about 30 s later; the second is the red failure', async () => {
    await runner.enqueueSync();
    await later(50);
    expect(stored().syncWait).toBe('Waiting for the Eyefinity page to load.');
    expect(stored().lastSync).toBeNull();
    expect(calls).toBe(1);
    await later(29_000);
    expect(calls).toBe(1);
    await later(2_000);
    expect(calls).toBe(2);
    expect(stored().lastSync).toMatchObject({ ok: false, text: transient.kind === 'failed' ? transient.text : '' });
    expect(stored().syncWait).toBeNull();
    await later(120_000);
    expect(calls).toBe(2); // no further automatic try: the alarm is the safety net
  });

  it('a sent sync resets the count, so the next transient one is soft again', async () => {
    await runner.enqueueSync();
    await later(50);
    outcome = { kind: 'sent' };
    await later(31_000);
    expect(stored().lastSync).toMatchObject({ ok: true });
    outcome = transient;
    await runner.enqueueSync();
    await later(50);
    expect(stored().lastSync).toMatchObject({ ok: true });
    expect(stored().syncWait).toBe('Waiting for the Eyefinity page to load.');
  });

  it('a failure that is not transient is red at once', async () => {
    outcome = { kind: 'failed', text: 'Boom' };
    await runner.enqueueSync();
    await later(50);
    expect(stored().lastSync).toMatchObject({ ok: false, text: 'Boom' });
  });
});

describe('runner clears the dialog a stopped booking left open', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: string[];
  let formOpen: boolean;
  let dialogTime: string;

  const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '10:00', endTime: '10:30' };
  const request = { id: 'r2', status: 'approved', patient: { firstName: 'Ann', lastName: 'Lee' }, appointment: slot };
  const visit = { appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '10:00', status: [] };
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const stopped = { kind: 'error', text: 'The slot could not be filled.' };
  let runner: ReturnType<typeof createRunner>;

  /** A leftover dialog for 9:00 AM is open; r1 is the earlier booking, with the given stage and note. */
  async function start(opts: { stages?: Record<string, unknown>; notes?: Record<string, unknown>; watching?: boolean } = {}) {
    local[STAGES_KEY] = opts.stages ?? {};
    session[RUN_STATE_KEY] = { ...EMPTY_STATE, notes: opts.notes ?? {}, ...(opts.watching ? { watching: { id: 'r1', tabId: 1, until: Date.now() + 600_000 } } : {}) };
    runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r2');
    await later(30_000);
  }
  const EMPTY_STATE: RunState = { queue: [], busy: null, notes: {}, reports: {}, watching: null, lastSync: null, syncWait: null, retries: {} };
  const r1Slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' };
  const old = (step: string, at: unknown = r1Slot) => ({ r1: { before: [], step, at: Date.now(), ...(at ? { slot: at } : {}) } });

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    local = {};
    sent = [];
    formOpen = true;
    dialogTime = '9:00 AM';
    vi.mocked(markRequestScheduled).mockReset();
    vi.mocked(claimRequest).mockReset();
    vi.mocked(claimRequest).mockResolvedValue(undefined);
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
        sendMessage: async (_id: number, m: { type: string }) => {
          sent.push(m.type);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return formOpen ? { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } } : { ok: false, error: 'No form.' };
            case 'READ_APPT_SLOT': return { ok: true, open: formOpen, resource: 'Dr P', date: '12/10/2026', time: dialogTime };
            case 'APPLY_FILL': return { ok: true, report: { results: [], noData: [], notBound: [], labels: {} } };
            case 'READ_APPT_FIELDS': return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '10:00 AM' };
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE': return { ok: true };
            case 'CLOSE_APPT_DIALOG': formOpen = false; return { ok: true, wasOpen: true };
            case 'OPEN_SLOT': formOpen = true; dialogTime = '10:00 AM'; return { ok: true };
            case 'READ_DAY': return { ok: true, appointments: sent.includes('PRESS_SAVE') ? [visit] : [], areas: null };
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

  it('closes it when an earlier stopped booking opened a slot, then the new booking goes ahead', async () => {
    await start({ stages: old('opened'), notes: { r1: stopped } });
    expect(sent.indexOf('CLOSE_APPT_DIALOG')).toBeGreaterThan(-1);
    expect(sent.indexOf('CLOSE_APPT_DIALOG')).toBeLessThan(sent.indexOf('OPEN_SLOT'));
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(stored().notes.r2).toBeUndefined();
  });

  it('also when the earlier booking got as far as the patient step', async () => {
    await start({ stages: old('patient'), notes: { r1: stopped } });
    expect(sent).toContain('CLOSE_APPT_DIALOG');
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
  });

  it('never closes it while any booking has been filled (Save may have been pressed)', async () => {
    await start({ stages: { ...old('opened'), r3: { before: [], step: 'filled', at: Date.now() } }, notes: { r1: stopped } });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
    expect(sent).not.toContain('OPEN_SLOT');
    expect(stored().notes.r2?.text).toMatch(/The open dialog is for Dr P 12\/10\/2026 9:00 AM, not this visit.*Close it, then try again\./);
  });

  it('never closes it with no proof that a stopped booking opened it', async () => {
    await start({ stages: {}, notes: {} });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
    expect(stored().notes.r2?.text).toMatch(/The open dialog is for Dr P/);
  });

  it('never closes a dialog for a different slot than the stopped booking opened', async () => {
    await start({ stages: old('opened', { ...r1Slot, startTime: '11:00', endTime: '11:30' }), notes: { r1: stopped } });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
    expect(stored().notes.r2?.text).toMatch(/The open dialog is for Dr P/);
  });

  it('never counts a stage that recorded no slot', async () => {
    await start({ stages: old('opened', null), notes: { r1: stopped } });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
  });

  it('records the slot it opens in the stage, so a later stray dialog can be matched', async () => {
    formOpen = false;
    listPending.mockImplementation(async () => [{ ...request, id: 'r5' }]);
    const orig = (browser.tabs as unknown as { sendMessage: (...a: unknown[]) => unknown }).sendMessage;
    (browser.tabs as unknown as { sendMessage: unknown }).sendMessage = async (id: number, m: { type: string }) =>
      m.type === 'OPEN_SLOT' ? { ok: false, error: 'It is closed.' } : orig(id, m);
    local[STAGES_KEY] = {};
    runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r5');
    await later(30_000);
    expect((local[STAGES_KEY] as Record<string, { step: string; slot?: unknown }>).r5).toMatchObject({ step: 'opened', slot });
  });

  it('needs the stopped note as well as the stage', async () => {
    await start({ stages: old('opened'), notes: {} });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
  });

  it('never closes it while a new-patient form is being watched', async () => {
    await start({ stages: old('opened'), notes: { r1: stopped }, watching: true });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
  });

  it('does not count the new booking’s own stage as proof', async () => {
    await start({ stages: { r2: { before: [], step: 'opened', at: Date.now() } }, notes: { r2: stopped } });
    expect(sent).not.toContain('CLOSE_APPT_DIALOG');
  });

  it('clearStrayDialog for the calendar sync follows the same rules', async () => {
    runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    local[STAGES_KEY] = old('opened');
    session[RUN_STATE_KEY] = { ...EMPTY_STATE, notes: { r1: stopped } };
    expect(await runner.clearStrayDialog(1)).toBe(true);
    expect(formOpen).toBe(false);
    formOpen = true;
    local[STAGES_KEY] = { ...old('opened'), r3: { before: [], step: 'filled', at: Date.now() } };
    expect(await runner.clearStrayDialog(1)).toBe(false);
    expect(formOpen).toBe(true);
  });
});

describe('runner wide sync job and server notes', () => {
  let session: Record<string, unknown>;
  const request = {
    id: 'r1',
    status: 'approved',
    patient: { firstName: 'Ann', lastName: 'Lee' },
    appointment: { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' },
  };
  const stored = () => session[RUN_STATE_KEY] as RunState;

  beforeEach(() => {
    session = {};
    sendNote.mockReset();
    sendNote.mockResolvedValue(undefined);
    listPending.mockReset();
    listPending.mockResolvedValue([]);
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: { get: async () => ({}), set: async () => undefined },
      },
      tabs: { query: async () => [] },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('enqueueSync(true) runs the sync with 90 days ahead, the plain one with 6, and neither shows as a task', async () => {
    const calls: unknown[][] = [];
    const runner = createRunner({} as SendDeps, async (...a) => (calls.push(a), { kind: 'sent' }));
    await runner.enqueueSync();
    await settle();
    await runner.enqueueSync(true);
    await settle();
    expect(calls).toEqual([[false, 6], [false, 90]]);
    expect(await runner.status(SYNC_WIDE_JOB)).toEqual({ state: 'none' });
  });

  it('a wide sync that fails leaves the 5-minute sync status alone', async () => {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'failed', text: 'The calendar was not fully read.' }));
    await runner.enqueueSync(true);
    await settle();
    expect(stored().lastSync).toBeNull();
    expect(stored().queue).toEqual([]);
  });

  it('keeps a failed hourly sync for the panel, and forgets it once an hourly sync works', async () => {
    let outcome: SyncOutcome = { kind: 'failed', text: 'The calendar was not fully read.' };
    const runner = createRunner({} as SendDeps, async () => outcome);
    await runner.enqueueSync(true);
    await settle();
    expect(stored().lastWideSync).toMatchObject({ ok: false, text: 'The calendar was not fully read.' });
    outcome = { kind: 'skipped', reason: 'Eyefinity is not open.' };
    await runner.enqueueSync(true);
    await settle();
    expect(stored().lastWideSync).toMatchObject({ ok: false });
    outcome = { kind: 'sent' };
    await runner.enqueueSync(true);
    await settle();
    expect(stored().lastWideSync).toMatchObject({ ok: true });
    expect(stored().lastWideSync?.text).toBeUndefined();
  });

  it.each([[false, 'lastSync'], [true, 'lastWideSync']] as const)('says how many visits the server refused (hourly: %s)', async (wide, key) => {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent', refused: 2 }));
    await runner.enqueueSync(wide);
    await settle();
    expect(stored()[key]).toMatchObject({ ok: true, text: '2 visits were refused by the server and not saved.' });
  });

  it('sends a stop note to the server, and a clear when the booking starts again', async () => {
    listPending.mockResolvedValue([request]);
    vi.mocked(claimRequest).mockRejectedValueOnce(new ClaimRefusedError('Another computer is booking this one.'));
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await settle();
    expect(sendNote).toHaveBeenCalledWith('r1', { kind: 'error', text: expect.stringContaining('Another computer') }, expect.anything());
    expect(sendNote).toHaveBeenCalledWith('r1', null, expect.anything()); // cleared at the start of the run
    const calls = sendNote.mock.calls.filter((c) => c[0] === 'r1');
    expect(calls[0]![1]).toBeNull();
    expect(calls[calls.length - 1]![1]).toMatchObject({ kind: 'error' });
  });

  it('never throws out of the runner when the note cannot be sent', async () => {
    sendNote.mockRejectedValue(new Error('offline'));
    listPending.mockResolvedValue([request]);
    vi.mocked(claimRequest).mockRejectedValueOnce(new ClaimRefusedError('Another computer is booking this one.'));
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await settle();
    expect(stored().notes.r1).toMatchObject({ kind: 'error' });
    expect(stored().busy).toBeNull();
  });
});


describe('runner moves a visit by booking the new slot itself', () => {
  type Msg = { type: string; [k: string]: unknown };
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: Msg[];
  let calendar: RawEvent[];
  /** The open dialog: an empty slot, or (`id`) a visit opened from the calendar, with what its form shows. */
  let dialog: { date: string; startTime: string; id?: string; type?: string; minutes?: number; note?: string } | null;
  let findFails: boolean;
  let bookings: number; // how often Save made a new visit
  let stuck: string | null; // the form field Eyefinity does not take
  let results: { key: string; status: string }[];
  let searchFound: number;
  let listed: unknown[];

  const OLD_NOTE = 'Bring glasses\nPayment: Cash\nReason: Blurry';
  const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-17', startTime: '10:00', endTime: '10:30' };
  const oldSlot = { ...slot, date: '2026-12-16', startTime: '09:00', endTime: '09:30' };
  const move = {
    id: 'r1',
    status: 'move_in_ehr',
    externalAppointmentId: 'v1',
    patient: { firstName: 'Ann', lastName: 'Lee', dateOfBirth: '1990-01-02', details: { middleInitial: '', suffix: '', preferredName: '', addressLine2: '', birthSex: 'female', phoneType: 'mobile' } },
    appointment: slot,
    previousAppointment: oldSlot,
    insurance: { payBy: 'cash' },
    intake: { reasonForVisit: 'Something newer' },
  };
  const event = (id: string, date: string, time: string, over: Partial<RawEvent> = {}): RawEvent => {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    const [h, min] = time.split(':').map(Number) as [number, number];
    return { id, PatientId: 5, FirstName: 'Ann', LastName: 'Lee', start_date: new Date(y, m - 1, d, h, min), end_date: new Date(y, m - 1, d, h, min + 30), text: '', resourceId: 1, ...over } as RawEvent;
  };
  const oldVisit = (date = oldSlot.date, time = oldSlot.startTime, over: Partial<RawEvent> = {}) => event('v1', date, time, { Note: OLD_NOTE, ...over } as Partial<RawEvent>);
  /** A visit with its exam type on the card. */
  const visitOf = (id: string, date: string, time: string, type: string, minutes: number): RawEvent => {
    const e = event(id, date, time);
    return { ...e, end_date: new Date(e.start_date.getTime() + minutes * 60_000), text: `<div></div> ${type}<br/>Scheduled` };
  };
  const to24 = (t: string) => {
    const [, h, m, half] = /^(\d+):(\d+) ([AP])M$/.exec(t)!;
    return `${String((Number(h) % 12) + (half === 'P' ? 12 : 0)).padStart(2, '0')}:${m}`;
  };
  let onCancel: () => { ok: boolean; error?: string } | undefined;
  const removeOld = () => (calendar = calendar.filter((e) => String(e.id) !== 'v1'));
  const count = (type: string) => sent.filter((m) => m.type === type).length;
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const note = () => stored().notes.r1;
  const stage = () => (local[STAGES_KEY] as Record<string, Record<string, unknown>> | undefined)?.r1;
  const filledNote = () => (sent.find((m) => m.type === 'APPLY_FILL') as unknown as { response: { values: Record<string, string> } }).response.values['appointment.note'];
  const reportedIds = () => vi.mocked(markRequestScheduled).mock.calls.map((c) => c[1]);

  let runner: ReturnType<typeof createRunner>;
  async function run() {
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T15:00:00Z'));
    session = {};
    local = {};
    sent = [];
    calendar = [oldVisit()];
    dialog = null;
    findFails = false;
    stuck = null;
    bookings = 0;
    onCancel = () => ({ ok: false, error: 'A dialog is open in Eyefinity.' });
    results = [];
    searchFound = 0;
    listed = [move];
    vi.mocked(markRequestScheduled).mockReset();
    vi.mocked(markRequestCancelled).mockReset();
    vi.mocked(claimRequest).mockReset();
    listPending.mockReset();
    listPending.mockImplementation(async () => listed);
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
        sendMessage: async (_id: number, m: Msg) => {
          sent.push(m);
          switch (m.type) {
            case 'CAPTURE_SCHEMA': return { ok: true, request: { formType: dialog ? 'newAppointmentForm' : 'other', captureId: 'c' } };
            case 'READ_APPT_SLOT': {
              if (!dialog) return { ok: true, open: false };
              const [y, mo, d] = dialog.date.split('-');
              return { ok: true, open: true, resource: 'Dr P', date: `${mo}/${d}/${y}`, time: toEhrTime(dialog.startTime) };
            }
            case 'OPEN_VISIT': {
              const v = calendar.find((e) => String(e.id) === m.appointmentId)!;
              const a = toAppointment(v);
              dialog = { id: a.appointmentId, date: a.date, startTime: a.startTime, type: a.appointmentType, minutes: a.durationMinutes, note: a.note ?? '' };
              return { ok: true };
            }
            case 'VISIT_NOTE':
              if (m.set !== undefined) dialog!.note = m.set as string;
              return { ok: true, value: dialog!.note, maxLength: -1 };
            case 'OPEN_SLOT': dialog = { date: m.date as string, startTime: m.startTime as string }; return { ok: true };
            case 'APPLY_FILL': {
              const values = (m.response as { values: Record<string, string> }).values;
              if (dialog?.id) {
                const key = Object.keys(values)[0]!;
                if (key === stuck) return { ok: true, report: { results, noData: [], notBound: [], labels: {} } };
                // A Service type brings Eyefinity's own default Duration.
                if (key === 'appointment.type') Object.assign(dialog, { type: values[key], minutes: 20 });
                if (key === 'appointment.duration') dialog.minutes = parseInt(values[key]!, 10);
                if (key === 'appointment.startTime') dialog.startTime = to24(values[key]!);
              }
              return { ok: true, report: { results, noData: [], notBound: [], labels: {} } };
            }
            case 'CLICK_SEARCH': return { ok: true, found: searchFound, rows: [] };
            case 'READ_APPT_FIELDS':
              if (dialog?.id) return { ok: true, open: true, type: dialog.type, typeValue: '1', duration: `${dialog.minutes} min.`, durationValue: String(dialog.minutes), time: toEhrTime(dialog.startTime) };
              return { ok: true, open: true, type: 'Exam', typeValue: 'Exam', duration: '30 min.', durationValue: '30', time: '10:00 AM' };
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE':
              if (dialog!.id) {
                const { id, date, startTime, type, minutes, note } = dialog!;
                calendar = calendar.map((e) => (String(e.id) === id ? { ...visitOf(id!, date, startTime, type!, minutes!), Note: note!.replace(/\n/g, '&#10;') } : e));
              } else {
                bookings++;
                calendar.push(event('v2', dialog!.date, dialog!.startTime));
              }
              dialog = null;
              return { ok: true };
            case 'CLOSE_APPT_DIALOG': dialog = null; return { ok: true, wasOpen: true };
            case 'READ_DAY': return { ok: true, appointments: calendar.map(toAppointment).filter((a) => a.date === m.date), areas: null };
            case 'CANCEL_VISIT': return onCancel();
            case 'FIND_VISIT': {
              if (findFails) return { ok: false, error: 'Eyefinity did not send the calendar.' };
              const day = (ymd: unknown) => new Date(`${ymd as string}T00:00:00`);
              return findVisitById(async (from, to) => calendar.filter((e) => e.start_date >= from && e.start_date < to), m.appointmentId as string, day(m.from), day(m.to));
            }
          }
          return undefined;
        },
      },
    });
    runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const STILL_THERE =
    "The new visit is booked for Thu, Dec 17 10:00 AM (Dr P). The old one is still in Eyefinity on Wed, Dec 16 at 9:00 AM. ChartFill did not cancel it: A dialog is open in Eyefinity. Cancel it there, then press Confirm it's moved.";

  it('books the new slot, then stops without reporting while the old visit is still there', async () => {
    await run();
    expect(count('OPEN_SLOT')).toBe(1);
    expect(bookings).toBe(1);
    expect(claimRequest).toHaveBeenCalledTimes(1);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()).toEqual({ kind: 'info', text: STILL_THERE });
    expect(stage()).toMatchObject({ step: 'filled', savedAt: expect.any(Number) });
    expect(nextLabel(move as never, stage() as never)).toBe("Confirm it's moved");
  });

  describe('cancelling the old visit', () => {
    const cancelWorks = () => {
      onCancel = () => {
        removeOld();
        return { ok: true };
      };
    };

    it('sends the 90-day calendar after the move is reported, so the old visit leaves the web list at once', async () => {
      cancelWorks();
      const synced: number[] = [];
      runner = createRunner({} as SendDeps, async (_watching, daysAhead) => {
        expect(markRequestScheduled).toHaveBeenCalledTimes(1);
        synced.push(daysAhead);
        return { kind: 'sent' };
      });
      await run();
      expect(synced).toEqual([90]);
    });

    it('cancels exactly the old visit after the new one is saved, then reports the move', async () => {
      cancelWorks();
      await run();
      expect(sent.filter((m) => m.type === 'CANCEL_VISIT')).toEqual([
        { type: 'CANCEL_VISIT', appointmentId: 'v1', lastName: 'Lee', provider: 'Dr P', date: '2026-12-16', startTime: '09:00' },
      ]);
      expect(sent.findIndex((m) => m.type === 'PRESS_SAVE')).toBeLessThan(sent.findIndex((m) => m.type === 'CANCEL_VISIT'));
      expect(calendar.map((e) => e.id)).toEqual(['v2']);
      expect(reportedIds()).toEqual(['v2']);
      expect(note()).toBeUndefined();
      expect(stage()).toBeUndefined();
    });

    it('writes the new date on the old visit, as the calendar has it, before cancelling it', async () => {
      let noteAtCancel = '';
      onCancel = () => {
        noteAtCancel = toAppointment(calendar.find((e) => e.id === 'v1')!).note!;
        removeOld();
        return { ok: true };
      };
      await run();
      expect(noteAtCancel).toBe(`${OLD_NOTE}\nRescheduled to 12/17/2026 10:00 AM`);
      expect(filledNote()).toBe(OLD_NOTE); // the new visit does not say it
      expect(count('PRESS_SAVE')).toBe(2);
      expect(reportedIds()).toEqual(['v2']);
    });

    it('does not cancel the old visit when its note could not be written, and writes it once on the next try', async () => {
      cancelWorks();
      const send = browser.tabs.sendMessage as (id: number, m: Msg) => Promise<unknown>;
      let refuse = true;
      browser.tabs.sendMessage = (async (id: number, m: Msg) => (refuse && m.type === 'OPEN_VISIT' ? { ok: false, error: 'A dialog is already open. Close it first.' } : send(id, m))) as never;
      await run();
      expect(count('CANCEL_VISIT')).toBe(0);
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(note()!.text).toContain('ChartFill did not cancel it: A dialog is already open.');
      refuse = false;
      await run();
      expect(count('CANCEL_VISIT')).toBe(1);
      expect(reportedIds()).toEqual(['v2']);
    });

    it('waits for the calendar to drop it', async () => {
      onCancel = () => {
        setTimeout(removeOld, 2000);
        return { ok: true };
      };
      await run();
      expect(count('CANCEL_VISIT')).toBe(1);
      expect(reportedIds()).toEqual(['v2']);
    });

    it('is not reported while the calendar still shows it, even when Yes was pressed', async () => {
      onCancel = () => ({ ok: true });
      await run();
      expect(count('CANCEL_VISIT')).toBe(1);
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(note()!.text).toContain('Dec 16 at 9:00 AM. Cancel it there');
    });

    it('believes the calendar when the page did not answer but the visit is gone', async () => {
      onCancel = () => {
        removeOld();
        return undefined;
      };
      await run();
      expect(reportedIds()).toEqual(['v2']);
    });

    it('tries again on the next press, without booking again', async () => {
      await run();
      cancelWorks();
      await run();
      expect(bookings).toBe(1);
      expect(reportedIds()).toEqual(['v2']);
    });

    it('cancels nothing when the desk changed the move while it was being booked', async () => {
      cancelWorks();
      listPending.mockImplementation(async () => (count('PRESS_SAVE') ? [{ ...move, appointment: oldSlot }] : listed));
      await run();
      expect(count('PRESS_SAVE')).toBe(1);
      expect(count('CANCEL_VISIT')).toBe(0);
      expect(calendar).toHaveLength(2);
      expect(markRequestScheduled).not.toHaveBeenCalled();
    });

    it('cancels nothing when the old visit was moved to another time meanwhile', async () => {
      await run();
      cancelWorks();
      sent = [];
      calendar = [oldVisit('2026-12-18', '14:00'), ...calendar.filter((e) => String(e.id) !== 'v1')];
      await run();
      expect(count('CANCEL_VISIT')).toBe(0);
      expect(note()!.text).toContain('It is not at the time it was moved from.');
    });

    it('never runs when the new visit was not saved', async () => {
      cancelWorks();
      results = [{ key: 'appointment.type', status: 'notReady' }];
      await run();
      expect(count('CANCEL_VISIT')).toBe(0);
      expect(calendar.map((e) => e.id)).toEqual(['v1']);
    });

    it('never runs for an ordinary cancel', async () => {
      cancelWorks();
      listed = [{ ...move, status: 'cancel_in_ehr', appointment: oldSlot, previousAppointment: undefined }];
      await run();
      expect(count('CANCEL_VISIT')).toBe(0);
    });
  });

  it('reports the new id once the old visit is gone, and never books a second one', async () => {
    await run();
    await run(); // still there
    expect(note()).toEqual({ kind: 'info', text: STILL_THERE });
    removeOld();
    await run();
    expect(reportedIds()).toEqual(['v2']);
    expect(count('OPEN_SLOT')).toBe(1);
    expect(bookings).toBe(1);
    expect(note()).toBeUndefined();
    expect(stage()).toBeUndefined();
  });

  it('counts an old visit the calendar marks cancelled as gone', async () => {
    await run();
    calendar = [oldVisit(oldSlot.date, oldSlot.startTime, { text: '<div></div> Exam<br/>Cancelled' }), ...calendar.filter((e) => String(e.id) !== 'v1')];
    await run();
    expect(reportedIds()).toEqual(['v2']);
  });

  it('books nothing when the visit to move was already gone before it started', async () => {
    calendar = [];
    await run();
    expect(count('OPEN_SLOT')).toBe(0);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()).toMatchObject({ kind: 'error', text: expect.stringContaining('not in Eyefinity any more, so nothing was booked') });
  });

  it('never counts an unreadable calendar as the old visit being gone', async () => {
    await run();
    removeOld();
    findFails = true;
    await run();
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()!.text).toContain('Eyefinity did not send the calendar.');
  });

  it('opens nothing when the old note cannot be read', async () => {
    findFails = true;
    await run();
    expect(count('OPEN_SLOT')).toBe(0);
    expect(note()!.text).toContain('Eyefinity did not send the calendar.');
  });

  it('looks back to the old date when the visit moves earlier', async () => {
    const before = { ...oldSlot, date: '2027-06-20' };
    listed = [{ ...move, previousAppointment: before }];
    calendar = [oldVisit(before.date)];
    await run();
    expect(sent.find((m) => m.type === 'FIND_VISIT')).toMatchObject({ from: '2026-12-15', to: toDateKey(new Date(2027, 5, 20 + 90)) });
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()!.text).toContain('Sun, Jun 20');
  });

  it("uses the old visit's Eyefinity note as the whole note, with nothing appended", async () => {
    await run();
    expect(filledNote()).toBe(OLD_NOTE);
  });

  it('on another day, the new visit gets the new exam line in the copied note', async () => {
    listed = [{ ...move, previousAppointment: { ...oldSlot, notes: 'Bring glasses' }, appointment: { ...slot, notes: 'Dry eye line' } }];
    await run();
    expect(filledNote()).toBe('Dry eye line\nPayment: Cash\nReason: Blurry');
  });

  it('builds the usual note when the old visit has none', async () => {
    calendar = [oldVisit(oldSlot.date, oldSlot.startTime, { Note: '' } as Partial<RawEvent>)];
    await run();
    expect(filledNote()).toBe('Payment: Cash\nReason: Something newer');
  });

  it('never opens the new-patient form, even when the search finds nobody', async () => {
    results = [{ key: 'appointment.type', status: 'notReady' }];
    await run();
    expect(count('CLICK_SEARCH')).toBe(1);
    expect(count('CLICK_NEW_PATIENT')).toBe(0);
    expect(count('PRESS_SAVE')).toBe(0);
    expect(note()).toEqual({ kind: 'info', text: 'Patient search filled. Pick the patient, then press Move it in Eyefinity.' });
  });

  it('carries on with the open dialog after the patient was picked, without reading another day under it', async () => {
    results = [{ key: 'appointment.type', status: 'notReady' }];
    await run();
    results = [];
    sent = [];
    await run();
    expect(count('OPEN_SLOT')).toBe(0);
    expect(bookings).toBe(1);
    expect(filledNote()).toBe(OLD_NOTE);
    expect(note()).toEqual({ kind: 'info', text: STILL_THERE });
  });

  describe('within the same day', () => {
    const was = { ...slot, startTime: '09:00', endTime: '09:30', notes: 'Exam line\nBring glasses' };
    const only = () => toAppointment(calendar.find((e) => e.id === 'v1')!);
    const typed = () => sent.filter((m) => m.type === 'APPLY_FILL').flatMap((m) => Object.keys((m.response as { values: object }).values));
    beforeEach(() => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...slot, notes: was.notes } }];
      calendar = [{ ...visitOf('v1', slot.date, '09:00', 'Exam', 30), Note: 'Exam line&#10;Bring glasses&#10;Payment: Cash' }];
    });
    const nothingSaved = () => {
      expect(count('PRESS_SAVE')).toBe(0);
      expect(only()).toMatchObject({ startTime: '09:00', appointmentType: 'Exam', durationMinutes: 30 });
      expect(markRequestScheduled).not.toHaveBeenCalled();
      expect(dialog).toBeNull();
    };

    it('changes only the time of the visit itself: no second visit, nothing cancelled', async () => {
      await run();
      expect(note()).toBeUndefined();
      expect(typed()).toEqual(['appointment.startTime']);
      expect(calendar).toHaveLength(1);
      expect(only()).toMatchObject({ startTime: '10:00', appointmentType: 'Exam', durationMinutes: 30, note: 'Exam line\nBring glasses\nPayment: Cash' });
      expect([count('OPEN_SLOT'), count('CANCEL_VISIT'), count('PRESS_SAVE')]).toEqual([0, 0, 1]);
      expect(claimRequest).toHaveBeenCalledTimes(1);
      expect(reportedIds()).toEqual(['v1']);
    });

    it('changes the exam type alone, with its length and its line in the note', async () => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...was, type: 'Dry Eye', endTime: '09:45', notes: 'Dry eye line\nBring glasses' } }];
      await run();
      expect(note()).toBeUndefined();
      expect(only()).toMatchObject({ startTime: '09:00', appointmentType: 'Dry Eye', durationMinutes: 45, note: 'Dry eye line\nBring glasses\nPayment: Cash' });
      expect(typed()).not.toContain('appointment.startTime');
      expect(reportedIds()).toEqual(['v1']);
    });

    it('writes the new exam line when both exam types are the same Eyefinity service', async () => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...was, notes: 'Dry eye line\nBring glasses' } }];
      await run();
      expect(typed()).toEqual([]);
      expect(only()).toMatchObject({ startTime: '09:00', appointmentType: 'Exam', durationMinutes: 30, note: 'Dry eye line\nBring glasses\nPayment: Cash' });
      expect(reportedIds()).toEqual(['v1']);
    });

    it('changes type and time together', async () => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...slot, type: 'Dry Eye', endTime: '10:45', notes: 'Dry eye line' } }];
      await run();
      expect(only()).toMatchObject({ startTime: '10:00', appointmentType: 'Dry Eye', durationMinutes: 45 });
      expect(calendar).toHaveLength(1);
    });

    it('is done without opening anything when the visit already shows the change', async () => {
      calendar = [visitOf('v1', slot.date, '10:00', 'Exam', 30)];
      await run();
      expect(count('OPEN_VISIT')).toBe(0);
      expect(reportedIds()).toEqual(['v1']);
    });

    it('is not done when only the time was changed by hand and the exam type was not', async () => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...slot, type: 'Dry Eye', endTime: '10:45' } }];
      calendar = [visitOf('v1', slot.date, '10:00', 'Exam', 30)];
      await run();
      expect(only()).toMatchObject({ appointmentType: 'Dry Eye', durationMinutes: 45 });
      expect(reportedIds()).toEqual(['v1']);
    });

    it.each(['appointment.startTime', 'appointment.type'])('saves nothing when Eyefinity does not take %s', async (key) => {
      stuck = key;
      listed = [{ ...move, previousAppointment: was, appointment: { ...slot, type: 'Dry Eye', endTime: '10:45' } }];
      await run();
      nothingSaved();
      expect(note()!.text).toContain('Save was not pressed');
    });

    it('may overlap its own old time, but never another visit', async () => {
      listed = [{ ...move, previousAppointment: was, appointment: { ...slot, startTime: '09:15', endTime: '09:45' } }];
      await run();
      expect(only().startTime).toBe('09:15');
      vi.mocked(markRequestScheduled).mockClear();
      sent = [];
      calendar = [visitOf('v1', slot.date, '09:00', 'Exam', 30), { ...visitOf('v7', slot.date, '09:40', 'Exam', 20), FirstName: 'Bo', PatientId: 9 }];
      await run();
      nothingSaved();
      expect(count('OPEN_VISIT')).toBe(0);
      expect(note()!.text).toContain('is not free any more');
    });

    it('changes nothing when the visit was moved in Eyefinity meanwhile', async () => {
      calendar = [visitOf('v1', slot.date, '14:00', 'Exam', 30)];
      await run();
      expect(count('OPEN_VISIT')).toBe(0);
      expect(note()!.text).toContain('not at 9:00 AM where it was moved from');
    });

    it('books no second visit when a dialog is open in Eyefinity', async () => {
      dialog = { date: slot.date, startTime: '10:00' };
      await run();
      expect([count('APPLY_FILL'), count('PRESS_SAVE')]).toEqual([0, 0]);
      expect(note()!.text).toContain('A visit is open in Eyefinity.');
    });
  });

  it('only marks it done when the visit was moved by hand', async () => {
    calendar = [oldVisit(slot.date, slot.startTime)];
    await run();
    expect(reportedIds()).toEqual(['v1']);
    expect(claimRequest).not.toHaveBeenCalled();
    expect(count('OPEN_SLOT')).toBe(0);
  });

  it('does not report it when the old one was moved by hand after the new one was booked', async () => {
    await run();
    calendar = [oldVisit(slot.date, slot.startTime), event('v2', slot.date, slot.startTime)];
    await run();
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()).toMatchObject({ kind: 'error', text: expect.stringContaining('Two visits') });
  });

  it('changed back to the old time after the new one was booked: names the extra visit, and is done once that is gone', async () => {
    await run();
    listed = [{ ...move, appointment: oldSlot }];
    await run();
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(note()).toEqual({
      kind: 'error',
      text: "ChartFill booked Thu, Dec 17 10:00 AM (Dr P) before the time was changed, and that visit is still in Eyefinity. Cancel it there, then press Confirm it's moved.",
    });
    calendar = [oldVisit()];
    await run();
    expect(reportedIds()).toEqual(['v1']);
    expect(count('OPEN_SLOT')).toBe(1);
  });

  it('opens nothing when the claim is refused', async () => {
    vi.mocked(claimRequest).mockRejectedValueOnce(new ClaimRefusedError('Another computer is booking this one.'));
    await run();
    expect(count('OPEN_SLOT')).toBe(0);
    expect(note()).toEqual({ kind: 'error', text: 'Another computer is booking this one.' });
  });

  it('checks for the old visit too when the request has left the list', async () => {
    await run();
    listed = [];
    await run();
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(count('CANCEL_VISIT')).toBe(1); // the first run's only: a request that left the list never cancels a visit
    expect(note()!.text).toContain('ChartFill did not cancel it: The appointment was changed meanwhile.');
    removeOld();
    await run();
    expect(reportedIds()).toEqual(['v2']);
  });

  it('cancelled halfway: not reported cancelled while the new visit is in Eyefinity', async () => {
    await run();
    listed = [{ ...move, status: 'cancel_in_ehr', appointment: oldSlot, previousAppointment: undefined }];
    removeOld();
    await run();
    expect(markRequestCancelled).not.toHaveBeenCalled();
    expect(note()).toEqual({
      kind: 'error',
      text: "The new visit booked for the move is in Eyefinity on Thu, Dec 17 at 10:00 AM. Cancel it there too, then press Confirm it's cancelled.",
    });
    calendar = [];
    await run();
    expect(markRequestCancelled).toHaveBeenCalledTimes(1);
    expect(stage()).toBeUndefined();
  });

  it('a refused renewal does not replace the note of a move that was cancelled', async () => {
    await run();
    listed = [{ ...move, status: 'cancel_in_ehr', appointment: oldSlot }];
    vi.mocked(claimRequest).mockRejectedValue(new ClaimRefusedError('no'));
    await runner.renewHeldClaims();
    expect(note()).toEqual({ kind: 'info', text: STILL_THERE });
  });

  it('labels the button by how far the move got', () => {
    expect(nextLabel(move as never, undefined)).toBe('Move it in Eyefinity');
    expect(nextLabel(move as never, { step: 'opened' } as never)).toBe('Move it in Eyefinity');
  });
});
