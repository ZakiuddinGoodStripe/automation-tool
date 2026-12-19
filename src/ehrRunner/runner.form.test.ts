import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listPending = vi.fn();
vi.mock('../api/pendingRequests', () => ({
  listPendingRequests: (...a: unknown[]) => listPending(...a),
  markEhrConfirmation: vi.fn(),
  markRequestCancelled: vi.fn(),
  markRequestScheduled: vi.fn(),
}));
vi.mock('../api/ehrNote', () => ({ sendEhrNote: vi.fn() }));
vi.mock('../api/claimRequest', () => ({ claimRequest: vi.fn(), clientId: async () => 'c1' }));

import { markRequestScheduled } from '../api/pendingRequests';
import { createRunner } from './runner';
import { RUN_STATE_KEY, STAGES_KEY, type RunState } from './runState';
import type { SendDeps } from '../api/sendAppointments';

type Msg = { type: string; response?: { values?: Record<string, string> }; overwrite?: string[] };

const slot = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:45' };
const request = { id: 'r1', status: 'approved', patient: { firstName: 'Ann', lastName: 'Lee' }, appointment: slot };
const visit = { appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '09:00', status: [] };
const emptyReport = { results: [], noData: [], notBound: [], labels: {} };

/** A fake Eyefinity tab: the dialog, its three fields, and what Eyefinity does to them by itself. */
function setup() {
  const world = {
    session: {} as Record<string, unknown>,
    local: {} as Record<string, unknown>,
    sent: [] as Msg[],
    form: { type: '', duration: '20 min.', time: '9:00 AM' },
    formOpen: true,
    /** Eyefinity sets its own default Duration this long after a Service type is chosen. */
    defaultAfter: 300 as number | null,
    /** Eyefinity sets Duration back to its default this long after every write to Duration (a form that never settles). */
    revertAfter: null as number | null,
    onConfirmation: undefined as undefined | (() => void),
    /** What PRESS_SAVE answers. */
    saveReply: { ok: true } as unknown,
    calendarEmpty: false,
    readDayFails: false,
  };
  const types = () => world.sent.map((m) => m.type);
  const count = (t: string) => types().filter((x) => x === t).length;
  vi.stubGlobal('browser', {
    storage: {
      session: { get: async (k: string) => ({ [k]: world.session[k] }), set: async (i: Record<string, unknown>) => void Object.assign(world.session, i) },
      local: { get: async (k: string) => ({ [k]: world.local[k] }), set: async (i: Record<string, unknown>) => void Object.assign(world.local, i) },
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/x', active: true }],
      sendMessage: async (_id: number, m: Msg) => {
        world.sent.push(m);
        switch (m.type) {
          case 'CAPTURE_SCHEMA':
            return world.formOpen ? { ok: true, request: { formType: 'newAppointmentForm', captureId: 'c' } } : { ok: false, error: 'No form.' };
          case 'READ_APPT_SLOT':
            return { ok: true, open: world.formOpen, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' };
          case 'READ_APPT_FIELDS':
            return { ok: true, open: world.formOpen, type: world.form.type, typeValue: world.form.type, duration: world.form.duration, durationValue: world.form.duration, time: world.form.time };
          case 'APPLY_FILL': {
            const v = m.response?.values ?? {};
            if (v['appointment.type'] !== undefined) {
              world.form.type = v['appointment.type'];
              if (world.defaultAfter !== null) setTimeout(() => (world.form.duration = '20 min.'), world.defaultAfter);
            }
            if (v['appointment.duration'] !== undefined) {
              world.form.duration = v['appointment.duration'];
              if (world.revertAfter !== null) setTimeout(() => (world.form.duration = '20 min.'), world.revertAfter);
            }
            return { ok: true, report: emptyReport };
          }
          case 'SET_CONFIRMATION':
            world.onConfirmation?.();
            return { ok: true };
          case 'PRESS_SAVE':
            return world.saveReply;
          case 'CLOSE_APPT_DIALOG':
            world.formOpen = false;
            return { ok: true, wasOpen: true };
          case 'OPEN_SLOT':
            world.formOpen = true;
            world.form = { type: '', duration: '20 min.', time: '9:00 AM' };
            return { ok: true };
          case 'READ_DAY':
            if (world.readDayFails) return { ok: false, error: 'The calendar is not loaded.' };
            return { ok: true, appointments: types().includes('PRESS_SAVE') && !world.calendarEmpty ? [visit] : [], areas: null };
        }
        return undefined;
      },
    },
  });
  const stored = () => world.session[RUN_STATE_KEY] as RunState;
  const stage = () => (world.local[STAGES_KEY] as Record<string, Record<string, unknown>> | undefined)?.r1;
  async function run() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
    return runner;
  }
  return { world, types, count, stored, stage, run };
}

describe('runner checks the form right before Save', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
    t = setup();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sets Duration again when Eyefinity's own default replaced it after the Service type was chosen, then presses Save once", async () => {
    await t.run();
    expect(t.world.form.duration).toBe('45 min.');
    expect(t.count('PRESS_SAVE')).toBe(1);
    const again = t.world.sent.filter((m) => m.type === 'APPLY_FILL').at(-1)!;
    expect(again.response?.values).toEqual({ 'appointment.duration': '45 min.' });
    expect(again.overwrite).toEqual(['appointment.duration']);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
  });

  it('never presses Save, and names the field, when Duration keeps changing back', async () => {
    t.world.revertAfter = 100;
    await t.run();
    expect(t.count('PRESS_SAVE')).toBe(0);
    expect(t.stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringMatching(/Duration.*20 min\..*45 min\.|Duration.*45 min\..*20 min\./) });
    expect(markRequestScheduled).not.toHaveBeenCalled();
  });

  it('does not press Save when a field changes after the form had settled (checked again right before Save)', async () => {
    t.world.onConfirmation = () => (t.world.form.duration = '20 min.');
    await t.run();
    expect(t.count('PRESS_SAVE')).toBe(0);
    expect(t.stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('Duration') });
  });

  it('never overwrites Time: a different time stops the booking, and no APPLY_FILL carries it', async () => {
    t.world.defaultAfter = null;
    t.world.form.time = '9:05 AM';
    await t.run();
    expect(t.count('PRESS_SAVE')).toBe(0);
    expect(t.stored().notes.r1).toMatchObject({ kind: 'error', text: expect.stringContaining('Time') });
    for (const m of t.world.sent.filter((x) => x.type === 'APPLY_FILL')) {
      expect(m.overwrite ?? []).not.toContain('appointment.startTime');
    }
  });

  it('does not press Save when the form cannot be read', async () => {
    const send = browser.tabs.sendMessage as unknown as (id: number, m: Msg) => Promise<unknown>;
    (browser.tabs as { sendMessage: unknown }).sendMessage = async (id: number, m: Msg) => (m.type === 'READ_APPT_FIELDS' ? undefined : send(id, m));
    await t.run();
    expect(t.count('PRESS_SAVE')).toBe(0);
    expect(t.stored().notes.r1).toMatchObject({ kind: 'error' });
  });
});

describe('runner books again by itself when nothing was saved', () => {
  let t: ReturnType<typeof setup>;
  const filled = (extra: Record<string, unknown> = {}) => ({ r1: { before: [], step: 'filled', at: Date.now(), slot, ...extra } });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockResolvedValue([request]);
    t = setup();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('filled stage + dialog open + calendar read and empty: closes the form, opens the slot again, fills and saves once', async () => {
    t.world.local[STAGES_KEY] = filled();
    await t.run();
    const order = t.types();
    expect(order.indexOf('CLOSE_APPT_DIALOG')).toBeGreaterThan(-1);
    expect(order.indexOf('CLOSE_APPT_DIALOG')).toBeLessThan(order.indexOf('OPEN_SLOT'));
    expect(order.indexOf('OPEN_SLOT')).toBeLessThan(order.indexOf('PRESS_SAVE'));
    expect(t.count('PRESS_SAVE')).toBe(1);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
    expect(t.stored().notes.r1).toBeUndefined();
  });

  it('filled stage + no dialog + calendar read and empty: opens the slot again and saves once', async () => {
    t.world.local[STAGES_KEY] = filled();
    t.world.formOpen = false;
    await t.run();
    expect(t.count('OPEN_SLOT')).toBe(1);
    expect(t.count('PRESS_SAVE')).toBe(1);
    expect(markRequestScheduled).toHaveBeenCalledTimes(1);
  });

  it('stops and closes nothing when the calendar could not be read', async () => {
    t.world.local[STAGES_KEY] = filled();
    t.world.readDayFails = true;
    await t.run();
    expect(t.count('CLOSE_APPT_DIALOG')).toBe(0);
    expect(t.count('OPEN_SLOT')).toBe(0);
    expect(t.count('PRESS_SAVE')).toBe(0);
    expect(t.stored().notes.r1).toMatchObject({ kind: 'error' });
  });

  it('counts the automatic rebooks and keeps the count across the new stage', async () => {
    t.world.local[STAGES_KEY] = filled({ rebooks: 1 });
    t.world.calendarEmpty = true; // Save goes through but the visit never shows: the stage stays, with its count
    await t.run();
    expect(t.count('PRESS_SAVE')).toBe(1);
    expect(t.stage()).toMatchObject({ step: 'filled', rebooks: 2 });
  });

  it('stops at the third automatic attempt: nothing closed, nothing opened, no Save', async () => {
    t.world.local[STAGES_KEY] = filled({ rebooks: 2 });
    await t.run();
    expect(t.count('CLOSE_APPT_DIALOG')).toBe(0);
    expect(t.count('OPEN_SLOT')).toBe(0);
    expect(t.count('PRESS_SAVE')).toBe(0);
    const note = t.stored().notes.r1!;
    expect(note.text).toContain('Try again');
    expect(note.text).not.toMatch(/Fill again|Confirm it's saved/);
  });

  it('does not rebook over a dialog that is for another slot', async () => {
    t.world.local[STAGES_KEY] = filled({ slot: { ...slot, startTime: '10:00', endTime: '10:45' } });
    await t.run();
    expect(t.count('CLOSE_APPT_DIALOG')).toBe(0);
    expect(t.count('PRESS_SAVE')).toBe(0);
  });

  describe('only when Eyefinity never accepted a Save', () => {
    const second = async (runner: Awaited<ReturnType<typeof t.run>>) => {
      await runner.enqueue('r1');
      await vi.advanceTimersByTimeAsync(60_000);
    };

    it('Save accepted, form closed, visit not on the calendar yet: the next run does not rebook and says so', async () => {
      t.world.calendarEmpty = true;
      const runner = await t.run(); // Save ok, the calendar never shows the visit
      expect(t.count('PRESS_SAVE')).toBe(1);
      t.world.formOpen = false;
      await second(runner);
      expect(t.count('OPEN_SLOT')).toBe(0);
      expect(t.count('PRESS_SAVE')).toBe(1);
      expect(t.stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Eyefinity accepted the save, but the visit is not on the calendar yet') });
    });

    it('Save pressed with an unknown outcome and the form still open: never books again, closes its own form', async () => {
      t.world.saveReply = { ok: false, pressed: true, error: 'Save was pressed but the form is still open.' };
      t.world.calendarEmpty = true;
      const runner = await t.run();
      expect(t.count('PRESS_SAVE')).toBe(1);
      await second(runner);
      expect(t.count('PRESS_SAVE')).toBe(1);
      expect(t.count('OPEN_SLOT')).toBe(0);
      expect(t.count('CLOSE_APPT_DIALOG')).toBeGreaterThan(0);
      expect(t.stored().notes.r1).toMatchObject({ kind: 'info', text: expect.stringContaining('Eyefinity accepted the save, but the visit is not on the calendar yet') });
    });

    it('Save refused by Eyefinity (its warning is waiting), calendar empty: books again', async () => {
      t.world.saveReply = { ok: false, pressed: true, blocked: true, error: 'Eyefinity shows a warning.' };
      t.world.calendarEmpty = true;
      const runner = await t.run();
      expect(t.count('PRESS_SAVE')).toBe(1);
      await second(runner);
      expect(t.count('PRESS_SAVE')).toBe(2);
      expect(t.stage()).toMatchObject({ rebooks: 1 });
    });

    it('savedAt is kept on the stage across the stopped runs', async () => {
      t.world.calendarEmpty = true;
      const runner = await t.run();
      const at = t.stage()?.savedAt;
      expect(at).toEqual(expect.any(Number));
      t.world.formOpen = false;
      await second(runner);
      await second(runner);
      expect(t.stage()?.savedAt).toBe(at);
      expect(t.stage()).toMatchObject({ step: 'filled' });
    });
  });
});
