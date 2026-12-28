import type { FieldValue } from '../capture/types';
import type { Appointment } from './appointments';

/**
 * An approved appointment request from the scheduling web app (appointment-web, contract in
 * appointment-web/src/api/contract.ts). Only what the extension uses.
 */
export interface PendingRequest {
  id: string;
  /**
   * What ChartFill has to do: approved = put it into the EHR; move_in_ehr = the desk moved a visit already in the EHR
   * (`previousAppointment` is where it still is); cancel_in_ehr = the desk cancelled a visit that is in the EHR;
   * scheduled = in the EHR, but its Confirmation Status there must change, or its note is behind (see `taskKind`). Absent from older services, which only listed approved ones.
   */
  status?: 'approved' | 'move_in_ehr' | 'cancel_in_ehr' | 'scheduled';
  /** The EHR's id, once it is in the EHR. */
  externalAppointmentId?: string;
  /** The EHR's Confirmation Status: not confirmed until staff have checked the card (cash starts confirmed). */
  confirmation?: 'not_confirmed' | 'confirmed';
  /** The Confirmation Status the EHR has, as ChartFill last set it. A listed 'scheduled' visit differs from `confirmation`. */
  ehrConfirmation?: 'not_confirmed' | 'confirmed';
  /** The Follow up page's note, and the text of it ChartFill last wrote into the visit's Appointment Note. */
  verificationNote?: string | null;
  noteInEhr?: string | null;
  /** Its `notes` are the booking's notes before the move (blank: none); absent when the service did not say. */
  previousAppointment?: { type: string; provider: string; date: string; startTime: string; endTime: string; notes?: string };
  patient: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    dateOfBirth?: string;
    existingPatientId?: string;
    address?: { line1: string; city: string; state: string; zip: string };
    /** Only for a new patient (no existingPatientId): what the Add New Patient form asks beyond the above. */
    details?: {
      title?: string; // absent on requests made before the title was asked
      middleInitial: string;
      suffix: string;
      preferredName: string;
      addressLine2: string;
      birthSex: 'female' | 'male';
      phoneType: 'mobile' | 'home' | 'work';
      // Spelled as Eyefinity's own drop-downs since 2026-12-07; older requests may hold other wording, or none.
      referredBy?: string;
      language?: string;
      race?: string;
      ethnicity?: string;
      preferredContact?: '' | 'email' | 'mail' | 'phone'; // the web app's words; Eyefinity's list says Email / Mail / Phone
    };
  };
  appointment: { type: string; provider: string; date: string; startTime: string; endTime: string; notes?: string };
  /** A move only, set by the runner: the old visit's note as Eyefinity has it, used as the whole Appointment note. */
  ehrNote?: string;
  /** How the patient pays, as the front desk took it when booking. */
  insurance?: {
    payBy: 'insurance' | 'cash';
    planName: string;
    planType: string;
    memberId: string;
    policyholder: { isPatient: boolean; firstName: string; lastName: string; dateOfBirth: string };
    supplementary: string;
  };
  intake?: {
    dateOfBirth?: string;
    reasonForVisit?: string;
    medicalInsurance?: { company: string; memberId: string };
    visionInsurance?: { company: string; memberId: string };
  };
}

/** The durations Eyefinity's Duration dropdown offers, in minutes. Anything else cannot be selected. */
export const DURATION_MINUTES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 120];

const minutesOf = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** "09:30" and "10:00" -> "30 min." (the dropdown's own wording), or null when the length is not one it offers. */
export function toDurationLabel(startTime: string, endTime: string): string | null {
  const mins = minutesOf(endTime) - minutesOf(startTime);
  return DURATION_MINUTES.includes(mins) ? `${mins} min.` : null;
}

/** "13:30" -> "1:30 PM": the live time box's own format (verified: "3:25 PM"), which the calendar slot fills in already. */
export function toEhrTime(hhmm: string): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** YYYY-MM-DD -> MM/DD/YYYY, the format the EHR shows. */
export function toEhrDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : ymd;
}

/** The payment the desk took, as note lines: plan and member id, a Medicare supplement, another policyholder. */
export function paymentLines(i: PendingRequest['insurance']): string[] {
  if (!i) return [];
  if (i.payBy === 'cash') return ['Payment: Cash'];
  const plan = [i.planName.trim() && `${i.planName.trim()}${i.planType ? ` (${i.planType})` : ''}`, i.memberId.trim() && `Member ID ${i.memberId.trim()}`].filter(Boolean).join(', ');
  const holder = i.policyholder;
  return [
    plan && `Insurance: ${plan}`,
    i.supplementary.trim() && `Supplement plan: ${i.supplementary.trim()}`,
    !holder.isPatient && `Policyholder: ${`${holder.firstName} ${holder.lastName}`.trim()}${holder.dateOfBirth ? `, born ${toEhrDate(holder.dateOfBirth)}` : ''}`,
  ].filter((l): l is string => !!l);
}

const insuranceLine = (label: string, i?: { company: string; memberId: string }) =>
  i?.company.trim() ? `${label}: ${i.company.trim()} ${i.memberId.trim()}`.trim() : null;

/**
 * Values for the new-appointment form's keys (newAppointmentForm.config.ts). Empty values are left out so the
 * field stays blank rather than being filled with nothing. The dialog has no date or provider field (the clicked
 * calendar slot sets those), so they are not sent; the Pending card tells the operator which slot to open.
 */
export function toFormValues(r: PendingRequest): Record<string, FieldValue> {
  const typed = r.appointment.notes?.trim() ?? '';
  // The booking form writes the plans and the supplement into the notes itself: those lines are not said twice.
  const said = (line: string) =>
    (line.startsWith('Insurance: ') && /^(Medical|Vision) insurance: /m.test(typed)) || (line.startsWith('Supplement plan: ') && /^Supplement: /m.test(typed));
  const note = r.ehrNote ?? [
    typed,
    ...paymentLines(r.insurance).filter((line) => !said(line)),
    r.intake?.reasonForVisit?.trim() && `Reason: ${r.intake.reasonForVisit.trim()}`,
    insuranceLine('Medical', r.intake?.medicalInsurance),
    insuranceLine('Vision', r.intake?.visionInsurance),
  ]
    .filter(Boolean)
    .join('\n');
  const values: Record<string, string> = {
    'patient.lastName': r.patient.lastName.trim(),
    'patient.firstName': r.patient.firstName.trim(),
    // The desk takes the date of birth when booking; an older patient answer, when there is one, wins.
    'patient.dateOfBirth': toEhrDate(r.intake?.dateOfBirth || r.patient.dateOfBirth || ''),
    'appointment.type': r.appointment.type,
    'appointment.duration': toDurationLabel(r.appointment.startTime, r.appointment.endTime) ?? '',
    'appointment.startTime': toEhrTime(r.appointment.startTime),
    'appointment.note': note,
  };
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v));
}

export type TaskKind = 'approved' | 'move_in_ehr' | 'cancel_in_ehr' | 'confirm_in_ehr';

/** What ChartFill has to do. A visit already in the EHR is only listed when its Confirmation Status or note there must change. */
export function taskKind(r: PendingRequest): TaskKind {
  return r.status === 'scheduled' ? 'confirm_in_ehr' : (r.status ?? 'approved');
}

/** The Confirmation Status radio to tick. Only an explicit "confirmed" is Confirmed: an older service that sends nothing gets Not Confirmed. */
export function toConfirmationLabel(r: PendingRequest): 'Not Confirmed' | 'Confirmed' {
  return r.confirmation === 'confirmed' ? 'Confirmed' : 'Not Confirmed';
}

/** The visit's Confirmation Status in the EHR must change. A visit made in Eyefinity has no `ehrConfirmation`: never touched. */
export function confirmationDue(r: PendingRequest): boolean {
  return !!r.ehrConfirmation && !!r.confirmation && r.ehrConfirmation !== r.confirmation;
}

/** The Follow up note was changed since it was last written into the visit. */
export function noteBehind(r: PendingRequest): boolean {
  return (r.verificationNote ?? '') !== (r.noteInEhr ?? '');
}

/** "5551112222" -> "(555) 111-2222", the form's own mask. Anything that is not 10 digits is passed through as typed. */
export function toEhrPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  const ten = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : phone.trim();
}

/**
 * Values for the Add New Patient form's keys (newPatientForm.config.ts). Only a patient the desk did NOT match in
 * Eyefinity has these; an existing one has no `details` and gets nothing here. Blank values are left out.
 * Title and suffix are stored as the EHR spells them ("Jr."); a request made before that holds "Jr", so the full stop is
 * added. SSN, HIPAA and MRN are not sent.
 */
export function toPatientFormValues(r: PendingRequest): Record<string, FieldValue> {
  const p = r.patient;
  const d = p.details;
  if (!d) return {};
  const values: Record<string, string> = {
    'newPatient.title': d.title?.trim() ?? '',
    'newPatient.firstName': p.firstName.trim(),
    'newPatient.middleInitial': d.middleInitial.trim(),
    'newPatient.lastName': p.lastName.trim(),
    'newPatient.suffix': /^(jr|sr)$/i.test(d.suffix.trim()) ? `${d.suffix.trim()}.` : d.suffix.trim(),
    'newPatient.preferredName': d.preferredName.trim(),
    'newPatient.address1': p.address?.line1.trim() ?? '',
    'newPatient.address2': d.addressLine2.trim(),
    'newPatient.zip': p.address?.zip.trim() ?? '',
    'newPatient.city': p.address?.city.trim() ?? '',
    'newPatient.state': p.address?.state.trim() ?? '',
    'newPatient.phone': toEhrPhone(p.phone),
    'newPatient.phoneType': d.phoneType,
    'newPatient.email': p.email.trim(),
    'newPatient.dateOfBirth': toEhrDate(r.intake?.dateOfBirth || p.dateOfBirth || ''),
    'newPatient.birthSex': d.birthSex === 'male' ? 'M' : 'F',
    'newPatient.referredBy': d.referredBy?.trim() ?? '',
    'newPatient.language': d.language?.trim() ?? '',
    // Not asked any more; Eyefinity wants both.
    'newPatient.race': d.race?.trim() || 'Declined to Specify',
    'newPatient.ethnicity': d.ethnicity?.trim() || 'Declined to Specify',
    'newPatient.preferredContact': d.preferredContact ? d.preferredContact.charAt(0).toUpperCase() + d.preferredContact.slice(1) : '',
  };
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v));
}

export type SavedMatch =
  /** `confirmed`: the Confirmation Status the calendar shows for it, when the calendar says. */
  | { ok: true; appointmentId: string; confirmed?: boolean }
  | { ok: false; reason: 'notFound' | 'ambiguous' };

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** A calendar entry for this request's patient: by the EHR's patient id when the desk matched a chart, else by name. */
function isThisPatient(a: Appointment, r: PendingRequest): boolean {
  const id = r.patient.existingPatientId;
  if (id && a.patientId !== null) return String(a.patientId) === id;
  return sameText(a.firstName, r.patient.firstName) && sameText(a.lastName, r.patient.lastName);
}

/** An entry Eyefinity still shows but marks cancelled does not hold the slot. */
const isCancelled = (a: Appointment) => a.status.some((s) => /cancel/i.test(s));

/** The ids of this patient's visits on the request's day: taken before the slot is opened, so the saved one can be told apart. */
export function patientVisitIds(calendar: Appointment[], r: PendingRequest): string[] {
  return calendar.filter((a) => a.date === r.appointment.date && !isCancelled(a) && isThisPatient(a, r)).map((a) => a.appointmentId);
}

const found = (a: Appointment): SavedMatch => ({ ok: true, appointmentId: a.appointmentId, ...(typeof a.confirmed === 'boolean' ? { confirmed: a.confirmed } : {}) });

/**
 * Finds the appointment the operator saved in the EHR calendar, on the request's day, for this patient.
 * With `before` (the patient's visits on that day before the slot was opened): the one entry that is new, so a time
 * changed in the dialog or another visit the same day cannot mislead it. Without it: the one entry at the request's start
 * time. Exactly one is accepted; none or several are reported, never guessed, because the id goes back to the service.
 */
export function findSavedAppointment(calendar: Appointment[], r: PendingRequest, before?: string[]): SavedMatch {
  const people = calendar.filter((a) => a.date === r.appointment.date && !isCancelled(a) && isThisPatient(a, r));
  const hits = before ? people.filter((a) => !before.includes(a.appointmentId)) : people.filter((a) => a.startTime === r.appointment.startTime);
  if (hits.length === 1) return found(hits[0]!);
  return { ok: false, reason: hits.length === 0 ? 'notFound' : 'ambiguous' };
}

/**
 * A moved visit, read from the calendar of its new day: the EHR's id at the new start time (or, if Eyefinity gave it a
 * new id, this patient's one entry at that time). 'notFound' while it has not been moved there.
 */
export function findMovedAppointment(calendar: Appointment[], r: PendingRequest): SavedMatch {
  const live = calendar.filter((a) => a.date === r.appointment.date && !isCancelled(a));
  const byId = live.filter((a) => a.appointmentId === r.externalAppointmentId && a.startTime === r.appointment.startTime);
  if (byId.length === 1) return found(byId[0]!);
  return findSavedAppointment(live, r);
}

/** Is a visit to be cancelled still on its day's calendar (by its EHR id, else this patient at its start time)? */
export function stillBooked(calendar: Appointment[], r: PendingRequest): boolean {
  const live = calendar.filter((a) => a.date === r.appointment.date && !isCancelled(a));
  return r.externalAppointmentId
    ? live.some((a) => a.appointmentId === r.externalAppointmentId)
    : live.some((a) => a.startTime === r.appointment.startTime && isThisPatient(a, r));
}

/** The day nearest to `day` among `days` (yyyy-mm-dd), other than `day` itself; the later one wins a tie. */
export function nearestDay(days: string[], day: string): string | undefined {
  const gap = (d: string) => Math.abs(Date.parse(d) - Date.parse(day));
  return days.filter((d) => d !== day).sort((a, b) => gap(a) - gap(b) || b.localeCompare(a))[0];
}
