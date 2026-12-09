import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listPending = vi.fn();
vi.mock('../api/pendingRequests', () => ({
  listPendingRequests: (...a: unknown[]) => listPending(...a),
  markEhrConfirmation: vi.fn(),
  markRequestCancelled: vi.fn(),
  markRequestScheduled: vi.fn(),
}));

import { createRunner } from './runner';
import { RUN_STATE_KEY, STAGES_KEY, SYNC_JOB, type RunState } from './runState';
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
