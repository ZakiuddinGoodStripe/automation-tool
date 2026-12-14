import { describe, expect, it } from 'vitest';
import {
  buildExport,
  collectAppointments,
  parseCard,
  parseDateKey,
  shownProvider,
  toAppointment,
  toPatientDetails,
  attachPatientDetails,
  waitForSettle,
  withProvider,
  type RawEvent,
  type SchedulerLike,
  type WaitDeps,
} from './appointments';

const CARD =
  " <div class='scheduler-appt-title-row'><div class='schedule-appt-title-name-age'><div class='schedule-appt-title-name'>Jane Doe</div><div class='schedule-appt-title-age'>(76)</div></div> <div class='schedule-appt-title-icons'> <i class='scheduler-icon-note'></i> </div></div> Routine Vision Exam - Prev Pt<br/>Vision Insurance: No Insurance Selected<br/>Medical Insurance: Medicare Part B<br/>Confirmed<br/>Scheduled<br/>10:00 AM - 10:20 AM";

function event(over: Partial<RawEvent> = {}): RawEvent {
  return {
    id: 1,
    text: CARD,
    start_date: new Date(2026, 10, 3, 10, 0),
    end_date: new Date(2026, 10, 3, 10, 20),
    PatientId: 42,
    FirstName: 'Jane',
    LastName: 'Doe',
    resourceId: 8671,
    ...over,
  };
}

describe('parseCard', () => {
  it('reads type, age, insurances and status lines, and drops the time line', () => {
    expect(parseCard(CARD)).toEqual({
      age: 76,
      appointmentType: 'Routine Vision Exam - Prev Pt',
      visionInsurance: 'No Insurance Selected',
      medicalInsurance: 'Medicare Part B',
      status: ['Confirmed', 'Scheduled'],
      icons: ['note'],
    });
  });

  it("reads Eyefinity's icons from the title row", () => {
    const card = "<div class='scheduler-appt-title-row'><div class='schedule-appt-title-icons'> <i class='scheduler-icon-note'></i> <i class='scheduler-icon-confirmed'></i> <i class='scheduler-icon-minor'></i> </div></div> Exam";
    expect(parseCard(card).icons).toEqual(['note', 'confirmed', 'minor']);
  });

  it('tolerates an empty card', () => {
    expect(parseCard('')).toEqual({ age: null, appointmentType: '', visionInsurance: null, medicalInsurance: null, status: [], icons: [] });
  });
});

describe('toAppointment', () => {
  it("carries the event's Confirmed flag only when the event has one", () => {
    expect(toAppointment({ ...event(), Confirmed: false }).confirmed).toBe(false);
    expect(toAppointment({ ...event(), Confirmed: true }).confirmed).toBe(true);
    expect('confirmed' in toAppointment({ ...event(), Confirmed: undefined })).toBe(false);
  });
  it('uses structured fields for names and times', () => {
    const a = toAppointment(event());
    expect(a).toMatchObject({
      appointmentId: '1',
      patientId: 42,
      firstName: 'Jane',
      lastName: 'Doe',
      date: '2026-11-03',
      startTime: '10:00',
      endTime: '10:20',
      durationMinutes: 20,
      note: null,
      resourceId: '8671',
    });
  });
});

describe('parseDateKey', () => {
  it('accepts real dates and rejects malformed or impossible ones', () => {
    expect(parseDateKey('2026-11-03')).toEqual(new Date(2026, 10, 3));
    expect(parseDateKey('2026-02-30')).toBeNull();
    expect(parseDateKey('11/03/2026')).toBeNull();
  });
});

function fakeTime() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe('waitForSettle', () => {
  it('waits while requests are in flight, then reports settled', async () => {
    const time = fakeTime();
    let busyUntil = 1000;
    const deps: WaitDeps = { ...time, busy: () => time.now() < busyUntil, count: () => 0 };
    expect(await waitForSettle(deps)).toBe(true);
    // Never returns while busy; the quiet window starts from the last tick that saw activity.
    expect(time.now()).toBeGreaterThanOrEqual(1000);
  });

  it('gives up at the timeout', async () => {
    const time = fakeTime();
    const deps: WaitDeps = { ...time, busy: () => true, count: () => 0 };
    expect(await waitForSettle(deps, { timeoutMs: 1000 })).toBe(false);
  });
});

/** A scheduler that holds three weeks and "loads" a week's events when it is viewed. */
function fakeScheduler(weeks: Record<string, RawEvent[]>) {
  const loaded: RawEvent[] = [];
  const sunday = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay());
  let state = { date: new Date(2026, 10, 3), mode: 'week', min_date: sunday(new Date(2026, 10, 3)), max_date: new Date(2026, 10, 8) };
  const views: string[] = [];
  const scheduler: SchedulerLike = {
    getEvents: () => loaded,
    clearAll: () => void loaded.splice(0),
    getState: () => state,
    setCurrentView(date, mode) {
      const min = sunday(date);
      state = { date, mode, min_date: min, max_date: new Date(min.getFullYear(), min.getMonth(), min.getDate() + 7) };
      views.push(`${min.getMonth() + 1}/${min.getDate()}`);
      for (const e of weeks[`${min.getMonth() + 1}/${min.getDate()}`] ?? []) if (!loaded.includes(e)) loaded.push(e);
    },
  };
  return { scheduler, views };
}

describe('collectAppointments', () => {
  const idle = () => {
    const time = fakeTime();
    return { ...time, busy: () => false, count: () => 0 } satisfies WaitDeps;
  };

  it('walks each week in range, filters to the range, skips non-appointments, and restores the view', async () => {
    const w1 = event({ id: 1, start_date: new Date(2026, 10, 2, 9, 0), end_date: new Date(2026, 10, 2, 9, 20) });
    const w1late = event({ id: 2, start_date: new Date(2026, 10, 6, 15, 0), end_date: new Date(2026, 10, 6, 15, 20) });
    const closed = event({ id: 3, PatientId: undefined, text: 'Closed' });
    const w2 = event({ id: 4, start_date: new Date(2026, 10, 9, 8, 0), end_date: new Date(2026, 10, 9, 8, 20) });
    const { scheduler, views } = fakeScheduler({ '11/1': [w1, w1late, closed], '11/8': [w2] });

    // Range starts Tue Nov 3 and ends Mon Nov 9: spans two weeks, and Mon Nov 2 is out of range.
    const result = await collectAppointments(scheduler, new Date(2026, 10, 3), new Date(2026, 10, 9), idle());

    expect(result.appointments.map((a) => a.appointmentId)).toEqual(['2', '4']);
    expect(result.incompleteWeeks).toEqual([]);
    expect(views).toEqual(['11/1', '11/8', '11/1']); // last one is the restore to the original week
    expect(scheduler.getState().date).toEqual(new Date(2026, 10, 3));
  });

  it('reports weeks that did not finish loading', async () => {
    const { scheduler } = fakeScheduler({});
    const time = fakeTime();
    const result = await collectAppointments(
      scheduler,
      new Date(2026, 10, 3),
      new Date(2026, 10, 3),
      { ...time, busy: () => true, count: () => 0 },
      { timeoutMs: 500 },
    );
    expect(result.incompleteWeeks).toEqual(['2026-11-01']);
  });

  it('a fresh read drops a visit deleted in Eyefinity after its week was loaded', async () => {
    // Eyefinity keeps a loaded week and does not fetch it again: a visit deleted since stays in the page's memory.
    const kept = event({ id: 1, start_date: new Date(2026, 10, 3, 9, 0), end_date: new Date(2026, 10, 3, 9, 20) });
    const deleted = event({ id: 2, start_date: new Date(2026, 10, 3, 13, 10), end_date: new Date(2026, 10, 3, 13, 30) });
    const weeks: Record<string, RawEvent[]> = { '11/1': [kept, deleted] };
    const { scheduler } = fakeScheduler(weeks);
    const day = new Date(2026, 10, 3);
    await collectAppointments(scheduler, day, day, idle());
    weeks['11/1'] = [kept]; // deleted in Eyefinity

    expect((await collectAppointments(scheduler, day, day, idle())).appointments.map((a) => a.appointmentId)).toEqual(['1', '2']); // the stale cache
    expect((await collectAppointments(scheduler, day, day, idle(), undefined, undefined, true)).appointments.map((a) => a.appointmentId)).toEqual(['1']);
  });
});

describe('withProvider', () => {
  it('names the provider only when the Resource box shows exactly one', () => {
    const list = [toAppointment(event())];
    expect(withProvider(list, [' Bhuta, Priya '])[0]!.provider).toBe('Bhuta, Priya');
    expect(withProvider(list, [])[0]!.provider).toBeUndefined();
    expect(withProvider(list, ['A', 'B'])[0]!.provider).toBeUndefined();
  });
});

describe('shownProvider', () => {
  it('names the provider only when exactly one is shown', () => {
    expect(shownProvider([' Bhuta, Priya '])).toBe('Bhuta, Priya');
    expect(shownProvider([])).toBeUndefined();
    expect(shownProvider(['A', 'B'])).toBeUndefined();
    expect(shownProvider(['  '])).toBeUndefined();
  });
});

describe('buildExport', () => {
  it('wraps appointments with the range and a count', () => {
    const out = buildExport('2026-11-01', '2026-11-07', [toAppointment(event())], new Date('2026-11-03T00:00:00Z'), 'exp-1');
    expect(out).toMatchObject({
      kind: 'appointments',
      exportId: 'exp-1',
      from: '2026-11-01',
      to: '2026-11-07',
      count: 1,
      exportedAt: '2026-11-03T00:00:00.000Z',
    });
  });
});

describe('patient details', () => {
  const summary = {
    DateOfBirth: '8/8/1973', Sex: 'F', PrimaryPhone: '(239) 289-4416', Email: ' a@b.co ',
    Address: { Address1: '320 Bergus St', Address2: 'Apt 2', City: 'Naples', State: 'FL', ZipCode: '34117' },
  };

  it('reads the EHR patient summary', () => {
    expect(toPatientDetails(summary)).toEqual({
      dateOfBirth: '08/08/1973', gender: 'F', phone: '(239) 289-4416', email: 'a@b.co',
      address: '320 Bergus St, Apt 2', city: 'Naples', state: 'FL', zip: '34117',
    });
  });
  it('uses null for anything missing or malformed, and rejects a non-record', () => {
    expect(toPatientDetails({ DateOfBirth: 'unknown', Address: null })).toEqual({
      dateOfBirth: null, gender: null, phone: null, email: null, address: null, city: null, state: null, zip: null,
    });
    expect(toPatientDetails(null)).toBeNull();
  });
  it('looks each patient up once, attaches the result, and counts failures without stopping', async () => {
    const mk = (id: string, patientId: number | null) => ({ ...toAppointment(event()), appointmentId: id, patientId });
    const list = [mk('1', 7), mk('2', 7), mk('3', 8), mk('4', 9), mk('5', null)];
    const calls: number[] = [];
    const failed = await attachPatientDetails(list, async (id) => {
      calls.push(id);
      if (id === 8) throw new Error('boom');
      return id === 9 ? null : toPatientDetails(summary);
    });
    expect(calls.sort()).toEqual([7, 8, 9]);
    expect(failed).toBe(2);
    expect(list.map((a) => Boolean(a.patient))).toEqual([true, true, false, false, false]);
  });
});
