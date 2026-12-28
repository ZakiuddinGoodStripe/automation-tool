import { describe, expect, it } from 'vitest';
import type { Appointment } from './appointments';
import { findMovedAppointment, nearestDay, findSavedAppointment, patientVisitIds, paymentLines, stillBooked, taskKind, toConfirmationLabel, toDurationLabel, toEhrDate, toEhrTime, toFormValues, type PendingRequest } from './pendingRequests';

const req: PendingRequest = {
  id: 'r1',
  patient: { firstName: 'Ann', lastName: 'Lee', email: 'a@example.com', phone: '5551112222' },
  appointment: { type: 'Comprehensive Eye Exam', provider: 'Dr. Priya Bhuta', date: '2026-12-01', startTime: '09:00', endTime: '09:30' },
  intake: {
    dateOfBirth: '1990-01-05',
    reasonForVisit: 'Annual exam',
    medicalInsurance: { company: '', memberId: '' },
    visionInsurance: { company: 'VSP', memberId: 'X1' },
  },
};

const cal = (over: Partial<Appointment>): Appointment => ({
  appointmentId: 'E1', patientId: 1, firstName: 'ann', lastName: 'LEE', age: null, date: '2026-12-01', startTime: '09:00',
  endTime: '09:30', durationMinutes: 30, appointmentType: 'x', visionInsurance: null, medicalInsurance: null,
  status: [], note: null, telehealth: false, resourceId: null, ...over,
});

describe('toFormValues', () => {
  it('formats dates for the EHR and builds the note', () => {
    const v = toFormValues(req);
    expect(toEhrDate('2026-12-01')).toBe('12/01/2026');
    expect(v['patient.dateOfBirth']).toBe('01/05/1990');
    expect(v['appointment.duration']).toBe('30 min.');
    expect(v['appointment.startTime']).toBe('9:00 AM');
    // The dialog has no date, provider, phone or e-mail field, so none of them are sent.
    expect(Object.keys(v).sort()).toEqual([
      'appointment.duration', 'appointment.note', 'appointment.startTime', 'appointment.type',
      'patient.dateOfBirth', 'patient.firstName', 'patient.lastName',
    ]);
    expect(v['appointment.note']).toBe('Reason: Annual exam\nVision: VSP X1');
  });

  it("puts the desk's own note first in the appointment note", () => {
    const v = toFormValues({ ...req, appointment: { ...req.appointment, notes: ' Sunshine $0 copay ' } });
    expect(v['appointment.note']).toBe('Sunshine $0 copay\nReason: Annual exam\nVision: VSP X1');
  });

  it('leaves empty values out so fields stay blank', () => {
    const v = toFormValues({ ...req, intake: undefined, patient: { ...req.patient, email: ' ' } });
    expect(v).not.toHaveProperty('patient.email');
    expect(v).not.toHaveProperty('patient.dateOfBirth');
    expect(v).not.toHaveProperty('appointment.note');
  });
});

describe('the payment in the appointment note', () => {
  const insured = { payBy: 'insurance' as const, planName: 'Medicare Part B', planType: 'medical', memberId: '1333324', supplementary: 'AARP Plan G', policyholder: { isPatient: true, firstName: '', lastName: '', dateOfBirth: '' } };

  it('writes the plan, member id and supplement the desk took, before anything else in the note', () => {
    expect(paymentLines(insured)).toEqual(['Insurance: Medicare Part B (medical), Member ID 1333324', 'Supplement plan: AARP Plan G']);
    expect(toFormValues({ ...req, insurance: insured })['appointment.note']).toBe(
      ['Insurance: Medicare Part B (medical), Member ID 1333324', 'Supplement plan: AARP Plan G', 'Reason: Annual exam', 'Vision: VSP X1'].join('\n'),
    );
  });
  it('does not repeat a plan or supplement the desk notes already say', () => {
    const typed = 'Does not wear glasses or contacts\nMedical insurance: Medicare Part B, ID 1333324\nSupplement: AARP Plan G';
    const note = (notes: string, i: PendingRequest['insurance'] = insured) =>
      toFormValues({ ...req, intake: undefined, insurance: i, appointment: { ...req.appointment, notes } })['appointment.note'];
    expect(note(typed)).toBe(typed);
    expect(note('Vision insurance: VSP', { ...insured, supplementary: '' })).toBe('Vision insurance: VSP');
    // Another policyholder is said nowhere else, so that line stays.
    const holder = { isPatient: false, firstName: 'Bo', lastName: 'Lee', dateOfBirth: '1950-02-02' };
    expect(note(typed, { ...insured, policyholder: holder })).toBe(`${typed}\nPolicyholder: Bo Lee, born 02/02/1950`);
    // Not in the notes (a plan not on our list, or the desk removed the line): still written once.
    expect(note('Bring glasses')).toBe('Bring glasses\nInsurance: Medicare Part B (medical), Member ID 1333324\nSupplement plan: AARP Plan G');
  });
  it('names another policyholder, and says Cash for self-pay', () => {
    expect(paymentLines({ ...insured, supplementary: '', policyholder: { isPatient: false, firstName: 'Bo', lastName: 'Lee', dateOfBirth: '1950-02-02' } })).toEqual([
      'Insurance: Medicare Part B (medical), Member ID 1333324',
      'Policyholder: Bo Lee, born 02/02/1950',
    ]);
    expect(paymentLines({ ...insured, payBy: 'cash' })).toEqual(['Payment: Cash']);
    expect(paymentLines(undefined)).toEqual([]);
  });
});

describe('duration and time wording', () => {
  it('uses the dropdown wording and refuses a length it does not offer', () => {
    expect(toDurationLabel('09:00', '09:30')).toBe('30 min.');
    expect(toDurationLabel('09:00', '11:00')).toBe('120 min.');
    expect(toDurationLabel('09:00', '09:07')).toBeNull();
    expect(toDurationLabel('09:00', '10:45')).toBeNull(); // 105 min is not in the list
  });
  it('writes 12-hour times', () => {
    expect(toEhrTime('00:05')).toBe('12:05 AM');
    expect(toEhrTime('12:00')).toBe('12:00 PM');
    expect(toEhrTime('13:30')).toBe('1:30 PM');
  });
  it('leaves the duration out when the length is not selectable', () => {
    const v = toFormValues({ ...req, appointment: { ...req.appointment, endTime: '09:07' } });
    expect(v).not.toHaveProperty('appointment.duration');
  });
});

describe('findSavedAppointment', () => {
  it('matches one calendar entry ignoring name case', () => {
    expect(findSavedAppointment([cal({}), cal({ appointmentId: 'E2', startTime: '10:00' })], req)).toEqual({ ok: true, appointmentId: 'E1' });
  });
  it('reports none and several, never guesses', () => {
    expect(findSavedAppointment([cal({ date: '2026-12-02' })], req)).toEqual({ ok: false, reason: 'notFound' });
    expect(findSavedAppointment([cal({}), cal({ appointmentId: 'E2' })], req)).toEqual({ ok: false, reason: 'ambiguous' });
  });
  it('finds the new entry even when the operator changed the time in the dialog', () => {
    // Before the slot was opened the patient had E0 that day; after Save there is E1 at 9:15, not the booked 9:00.
    const after = [cal({ appointmentId: 'E0', startTime: '14:00' }), cal({ appointmentId: 'E1', startTime: '09:15' })];
    expect(findSavedAppointment(after, req, ['E0'])).toEqual({ ok: true, appointmentId: 'E1' });
    // Nothing new: not saved, so another visit the same day is never taken for it.
    expect(findSavedAppointment([cal({ appointmentId: 'E0', startTime: '14:00' })], req, ['E0'])).toEqual({ ok: false, reason: 'notFound' });
  });
  it('uses the chart id for an existing patient, so a spelling difference does not hide the visit', () => {
    const existing = { ...req, patient: { ...req.patient, firstName: 'Jon', existingPatientId: '77' } };
    expect(findSavedAppointment([cal({ firstName: 'Jonathan', patientId: 77 })], existing)).toEqual({ ok: true, appointmentId: 'E1' });
    expect(findSavedAppointment([cal({ firstName: 'Jon', patientId: 78 })], existing)).toEqual({ ok: false, reason: 'notFound' });
  });
  it('ignores an entry Eyefinity marks cancelled', () => {
    expect(findSavedAppointment([cal({ status: ['Cancelled'] })], req)).toEqual({ ok: false, reason: 'notFound' });
  });
  it('lists the patient visits that day for the before snapshot', () => {
    expect(patientVisitIds([cal({}), cal({ appointmentId: 'E2', lastName: 'Other' }), cal({ appointmentId: 'E3', date: '2026-12-02' })], req)).toEqual(['E1']);
  });
});

describe('findMovedAppointment and stillBooked', () => {
  const moved: PendingRequest = { ...req, status: 'move_in_ehr', externalAppointmentId: 'E1', appointment: { ...req.appointment, startTime: '11:00', endTime: '11:30' } };
  it('confirms a move only once the visit is at its new time', () => {
    expect(findMovedAppointment([cal({ startTime: '11:00' })], moved)).toEqual({ ok: true, appointmentId: 'E1' });
    expect(findMovedAppointment([cal({ startTime: '09:00' })], moved)).toEqual({ ok: false, reason: 'notFound' });
    // Eyefinity gave the moved visit a new id: still found by patient and time.
    expect(findMovedAppointment([cal({ appointmentId: 'E9', startTime: '11:00' })], moved)).toEqual({ ok: true, appointmentId: 'E9' });
  });
  it('carries the Confirmation Status the calendar shows, when it shows one', () => {
    expect(findSavedAppointment([cal({ confirmed: true })], req)).toEqual({ ok: true, appointmentId: 'E1', confirmed: true });
    expect(findSavedAppointment([cal({ confirmed: false })], req)).toEqual({ ok: true, appointmentId: 'E1', confirmed: false });
    expect(findMovedAppointment([cal({ startTime: '11:00', confirmed: true })], moved)).toEqual({ ok: true, appointmentId: 'E1', confirmed: true });
  });
  it('sees a cancelled visit as gone', () => {
    const cancel: PendingRequest = { ...req, status: 'cancel_in_ehr', externalAppointmentId: 'E1' };
    expect(stillBooked([cal({})], cancel)).toBe(true);
    expect(stillBooked([cal({ status: ['Cancelled'] })], cancel)).toBe(false);
    expect(stillBooked([cal({ appointmentId: 'E2' })], cancel)).toBe(false);
  });
});

describe('the Confirmation Status ticked in Eyefinity', () => {
  it('is Confirmed only when the service says so', () => {
    expect(toConfirmationLabel({ ...req, confirmation: 'confirmed' })).toBe('Confirmed');
    expect(toConfirmationLabel({ ...req, confirmation: 'not_confirmed' })).toBe('Not Confirmed');
    expect(toConfirmationLabel(req)).toBe('Not Confirmed'); // an older service sends nothing
  });
});

describe('what ChartFill has to do', () => {
  it('reads a listed visit already in the EHR as a Confirmation Status change', () => {
    expect(taskKind(req)).toBe('approved'); // older services send no status
    expect(taskKind({ ...req, status: 'cancel_in_ehr' })).toBe('cancel_in_ehr');
    expect(taskKind({ ...req, status: 'scheduled', confirmation: 'confirmed', ehrConfirmation: 'not_confirmed' })).toBe('confirm_in_ehr');
  });
});

describe('nearestDay', () => {
  it('picks the closest other day with a task, the later one on a tie', () => {
    expect(nearestDay(['2026-12-01', '2026-12-08'], '2026-12-05')).toBe('2026-12-08');
    expect(nearestDay(['2026-12-04', '2026-12-08'], '2026-12-05')).toBe('2026-12-04');
    expect(nearestDay(['2026-12-03', '2026-12-07'], '2026-12-05')).toBe('2026-12-07');
  });
  it('is undefined when every task is on the day shown', () => {
    expect(nearestDay(['2026-12-05'], '2026-12-05')).toBeUndefined();
  });
});
