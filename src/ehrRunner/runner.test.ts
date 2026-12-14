import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listPending = vi.fn();
vi.mock('../api/pendingRequests', () => ({
  listPendingRequests: (...a: unknown[]) => listPending(...a),
  markEhrConfirmation: vi.fn(),
  markRequestCancelled: vi.fn(),
  markRequestScheduled: vi.fn(),
}));

vi.mock('../api/claimRequest', () => ({ claimRequest: vi.fn(), clientId: async () => 'c1' }));

import { markRequestScheduled } from '../api/pendingRequests';
import { claimRequest } from '../api/claimRequest';
import { ClaimRefusedError, SendAppointmentsError } from '../api/sendAppointments';
import { createRunner, nextLabel } from './runner';
import { RUN_LOG_KEY, RUN_STATE_KEY, STAGE_REQUESTS_KEY, STAGES_KEY, SYNC_JOB, type RunState } from './runState';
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
            case 'SET_CONFIRMATION': return { ok: true };
            case 'PRESS_SAVE': return saveReply;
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

  it('never presses Save again when the stage is filled and the dialog is still open', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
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
            case 'SET_CONFIRMATION': return confirmationOk ? { ok: true } : { ok: false, error: 'No confirmation box.' };
            case 'PRESS_SAVE': return stillOpen;
            case 'PRESS_SCHEDULE': return { ok: false, pressed: false, error: 'Eyefinity is not showing its Appointment Validation dialog.' };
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

  it("presses Save once: Save leaves the form open, the visit is not found, then Confirm it's saved never presses it again", async () => {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('still open') });
    await runner.enqueue('r1'); // Confirm it's saved
    await vi.advanceTimersByTimeAsync(60_000);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(markRequestScheduled).not.toHaveBeenCalled();
    expect(stored().notes.r1).toMatchObject({ kind: 'refill' });
  });

  it('presses no Save when the background restarts in the middle of a Save and the dialog is still open', async () => {
    local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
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

    it.each([
      ['appointment.duration', 'kept', '45 min.', 'Duration'],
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
