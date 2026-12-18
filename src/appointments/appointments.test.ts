import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  buildExport,
  readServiceTypes,
  collectAppointments,
  dataUrl,
  findVisitById,
  parseCard,
  parseDateKey,
  parseEhrDate,
  shownProvider,
  toAppointment,
  toDateKey,
  toRawEvents,
  toPatientDetails,
  attachPatientDetails,
  waitForSettle,
  withProvider,
  type Appointment,
  type RawEvent,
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

describe('parseEhrDate', () => {
  it("reads Eyefinity's MM/dd/yyyy HH:mm as a local time and rejects anything else", () => {
    expect(parseEhrDate('12/15/2026 12:00')).toEqual(new Date(2026, 11, 15, 12, 0));
    expect(parseEhrDate('1/5/2026 9:05')).toEqual(new Date(2026, 0, 5, 9, 5));
    expect(parseEhrDate('12/15/2026 12:00:30')).toEqual(new Date(2026, 11, 15, 12, 0, 30));
    expect(parseEhrDate('2026-12-15')).toBeNull();
  });
});

describe('toRawEvents', () => {
  const wire = { id: 5, PatientId: 42, start_date: '12/15/2026 12:00', end_date: '12/15/2026 12:20' };

  it('turns the time strings into dates', () => {
    const [e] = toRawEvents([wire]);
    expect(e!.start_date).toEqual(new Date(2026, 11, 15, 12, 0));
    expect(e!.end_date).toEqual(new Date(2026, 11, 15, 12, 20));
    expect(e!.id).toBe(5);
  });
  it('throws when the reply is not a list', () => {
    expect(() => toRawEvents({ error: 'signed out' })).toThrow(/did not send the calendar/);
  });
  it('throws on a visit without an id instead of merging it with the others', () => {
    for (const id of [undefined, null, '']) {
      expect(() => toRawEvents([{ ...wire, id }])).toThrow('Eyefinity sent a visit without an id. Nothing was read.');
    }
  });
  it('throws on a time it cannot read instead of dropping the visit', () => {
    expect(() => toRawEvents([wire, { ...wire, id: 6, start_date: 'tomorrow' }])).toThrow(/cannot read \(tomorrow\)/);
  });
});

describe('dataUrl', () => {
  it("builds the calendar's own week request from its load url", () => {
    const url = new URL(
      dataUrl('Data?userId=7&officeId=1946&inactive=0', 'https://pm.eyefinity.com/Appointments/Calendar', new Date(2026, 11, 13), new Date(2026, 11, 20), -330, 99),
    );
    expect(url.pathname).toBe('/Appointments/Data');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      userId: '7',
      officeId: '1946',
      inactive: '0',
      from: '2026-12-13',
      to: '2026-12-20',
      timeshift: '-330',
      uid: '99',
    });
  });
});

describe('collectAppointments', () => {
  const at = (id: number, day: number, hour = 9, over: Partial<RawEvent> = {}) =>
    event({ id, start_date: new Date(2026, 10, day, hour, 0), end_date: new Date(2026, 10, day, hour, 20), ...over });
  const key = (d: Date) => toDateKey(d);

  it('reads only what the fetch returns, filters to the range, skips non-appointments and sorts', async () => {
    const all = [at(2, 6, 15), at(1, 2), at(3, 4, 9, { PatientId: undefined, text: 'Closed' }), at(4, 9, 8), at(5, 3, 9)];
    const calls: string[] = [];
    const fetchEvents = async (from: Date, to: Date) => {
      calls.push(`${key(from)}..${key(to)}`);
      return all;
    };
    // Tue Nov 3 to Mon Nov 9 is seven days, so one request; Mon Nov 2 is out of range.
    const result = await collectAppointments(fetchEvents, new Date(2026, 10, 3), new Date(2026, 10, 9), '8671');
    expect(result.appointments.map((a) => a.appointmentId)).toEqual(['5', '2', '4']);
    expect(result.incompleteWeeks).toEqual([]);
    expect(calls).toEqual(['2026-11-03..2026-11-10']);
  });

  it('asks in chunks of at most seven days', async () => {
    const calls: string[] = [];
    await collectAppointments(
      async (from, to) => {
        calls.push(`${key(from)}..${key(to)}`);
        return [];
      },
      new Date(2026, 10, 3),
      new Date(2026, 10, 12),
      '8671',
    );
    expect(calls).toEqual(['2026-11-03..2026-11-10', '2026-11-10..2026-11-13']);
  });

  it("does not read a visit that is only in the page's memory", async () => {
    // A visit that is only in the page's memory (pressed Save, Eyefinity has not saved it) is not read: only the server's list counts.
    const saved = at(1, 3);
    const result = await collectAppointments(async () => [saved], new Date(2026, 10, 3), new Date(2026, 10, 3), '8671');
    expect(result.appointments.map((a) => a.appointmentId)).toEqual(['1']);
  });

  it('drops a visit deleted in Eyefinity on the next read', async () => {
    const kept = at(1, 3);
    const deleted = at(2, 3, 13);
    let list = [kept, deleted];
    const day = new Date(2026, 10, 3);
    const read = async () => (await collectAppointments(async () => list, day, day, '8671')).appointments.map((a) => a.appointmentId);
    expect(await read()).toEqual(['1', '2']);
    list = [kept];
    expect(await read()).toEqual(['1']);
  });

  it('reports a chunk that failed and still reads the others', async () => {
    const result = await collectAppointments(
      async (from) => {
        if (key(from) === '2026-11-10') throw new Error('boom');
        return [at(1, 4)];
      },
      new Date(2026, 10, 3),
      new Date(2026, 10, 12),
      '8671',
    );
    expect(result.incompleteWeeks).toEqual(['2026-11-10']);
    expect(result.error).toBe('boom');
    expect(result.appointments.map((a) => a.appointmentId)).toEqual(['1']);
  });

  it("keeps only the chosen provider's visits when the server sends several providers", async () => {
    const day = new Date(2026, 10, 3);
    const both = [at(1, 3, 9, { resourceId: 8671 }), at(2, 3, 10, { resourceId: 9999 }), at(3, 3, 11, { resourceId: '8671' })];
    const result = await collectAppointments(async () => both, day, day, '8671');
    expect(result.appointments.map((a) => a.appointmentId)).toEqual(['1', '3']);
  });
  it("gives an empty day when the week only has another provider's visits", async () => {
    const day = new Date(2026, 10, 3);
    const result = await collectAppointments(async () => [at(1, 3, 9, { resourceId: 9999 })], day, day, '8671');
    expect(result.appointments).toEqual([]);
    expect(result.incompleteWeeks).toEqual([]);
  });
  it('throws on a visit without a provider instead of guessing whose it is', async () => {
    const day = new Date(2026, 10, 3);
    for (const resourceId of [undefined, null]) {
      await expect(collectAppointments(async () => [at(1, 3, 9, { resourceId: resourceId as unknown as undefined })], day, day, '8671')).rejects.toThrow(
        'Eyefinity sent a visit without a provider. Nothing was read.',
      );
    }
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

  it('carries the service types only when there are some', () => {
    const list = [{ id: '197367', name: 'Comprehensive Exam - New Pt. - Self Pay' }];
    const base: [string, string, Appointment[], Date, string] = ['2026-11-01', '2026-11-07', [], new Date('2026-11-03T00:00:00Z'), 'exp-1'];
    expect(buildExport(...base, undefined, list).services).toEqual(list);
    expect(buildExport(...base, undefined, [])).not.toHaveProperty('services');
    expect(buildExport(...base)).not.toHaveProperty('services');
  });
});

describe('readServiceTypes', () => {
  const select = (html: string) => new JSDOM(`<select id="filterServiceSelect">${html}</select>`).window.document.querySelector('select');

  it('keeps the office service types (numeric id above 0) in Eyefinity order', () => {
    const el = select(
      '<option value="-1">All</option><option value="0">Any Service Type</option>' +
        '<option value="2622944"> Treatment Package </option><option value="197378">92310.3 -RGP Contact Lens Fit</option><option value="5">  </option><option value="x">Odd</option>',
    );
    expect(readServiceTypes(el)).toEqual([
      { id: '2622944', name: 'Treatment Package' },
      { id: '197378', name: '92310.3 -RGP Contact Lens Fit' },
    ]);
  });

  it('is empty without the select', () => {
    expect(readServiceTypes(null)).toEqual([]);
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

describe('findVisitById', () => {
  const at = (id: number, day: number, over: Partial<RawEvent> = {}) =>
    event({ id, start_date: new Date(2026, 10, day, 9, 0), end_date: new Date(2026, 10, day, 9, 20), ...over });

  it("starts every week's read at once, so 90 days fit in the bridge's 30 s", async () => {
    const started: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchEvents = async (from: Date) => {
      started.push(from.getDate());
      await gate;
      return [];
    };
    const pending = findVisitById(fetchEvents, '7', new Date(2026, 10, 3), new Date(2026, 10, 20));
    await Promise.resolve();
    expect(started).toEqual([3, 10, 17]);
    release();
    expect(await pending).toEqual({ ok: true, found: null });
  });

  it('finds the visit in a later chunk', async () => {
    const calls: number[] = [];
    const fetchEvents = async (from: Date) => {
      calls.push(from.getDate());
      return from.getDate() === 10 ? [at(7, 12)] : [];
    };
    const result = await findVisitById(fetchEvents, '7', new Date(2026, 10, 3), new Date(2026, 10, 20));
    expect(result).toEqual({ ok: true, found: { date: '2026-11-12', startTime: '09:00', resourceId: '8671' } });
    expect(calls).toEqual([3, 10, 17]); // every week is read: they are fetched at once
  });

  it("finds another provider's visit: there is no provider filter", async () => {
    const result = await findVisitById(async () => [at(7, 4, { resourceId: 9999 })], '7', new Date(2026, 10, 3), new Date(2026, 10, 5));
    expect(result).toEqual({ ok: true, found: { date: '2026-11-04', startTime: '09:00', resourceId: '9999' } });
  });

  it('says not found only when every chunk was read', async () => {
    const result = await findVisitById(async () => [at(8, 4)], '7', new Date(2026, 10, 3), new Date(2026, 10, 20));
    expect(result).toEqual({ ok: true, found: null });
  });

  it('is an error, not "not found", when a chunk fails', async () => {
    const fetchEvents = async (from: Date) => {
      if (from.getDate() === 10) throw new Error('Eyefinity did not send the calendar.');
      return [];
    };
    const result = await findVisitById(fetchEvents, '7', new Date(2026, 10, 3), new Date(2026, 10, 20));
    expect(result).toEqual({ ok: false, error: 'Eyefinity did not send the calendar.' });
  });

  it('does not count a visit the calendar marks cancelled', async () => {
    const cancelled = at(7, 4, { text: CARD.replace('Scheduled', 'Cancelled') });
    expect(await findVisitById(async () => [cancelled], '7', new Date(2026, 10, 3), new Date(2026, 10, 5))).toEqual({ ok: true, found: null });
  });
});
