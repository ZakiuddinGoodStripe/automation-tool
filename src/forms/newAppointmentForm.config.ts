import type { FormConfig } from './types';

/**
 * Target: the "Add Appointment" dialog on the Eyefinity Encompass calendar (Appointments > Calendar).
 *
 * Bound to the real dialog, from a read-only capture the operator ran on 2026-11-25 (scripts/capture-dialog-readonly.js).
 * What that capture showed, and what follows from it:
 * - The patient is not typed in: the dialog SEARCHES for an existing one. Only the search boxes are filled; the
 *   operator presses Search and picks the person. A patient is never picked automatically, because a wrong match
 *   would put the appointment on the wrong chart.
 * - The service type, duration and note exist but the service type stays disabled until a patient is chosen, so a
 *   second Fill after choosing the patient completes them (a disabled field is reported "not ready", never forced).
 * - The dialog has no date field and no provider field: both come from the calendar slot that was clicked, so the
 *   operator opens the right day, provider column and time first. Its length is a Duration dropdown, not an end time.
 * - The search boxes have class hooks (`patientSearch_*`); their ids carry a counter (`ui-id-6_lastName`) that changes
 *   every time the dialog opens, so ids are never used here.
 * - `#appointmentTime` is 12-hour `h:mm AM/PM` with no leading zero (verified: "3:25 PM"). The slot fills it in already,
 *   so a differing value is kept and shown to the operator, never overwritten, except when a saved visit is given a new
 *   time (runner.ts, editVisit).
 */
export const newAppointmentFormConfig: FormConfig = {
  formType: 'newAppointmentForm',
  match: { urlPattern: 'pm\\.eyefinity\\.com/.*[Cc]alendar', domSignature: '#appointmentDuration' },
  fields: [
    { key: 'patient.lastName', title: 'Patient search: last name', selector: 'input.patientSearch_lastName' },
    { key: 'patient.firstName', title: 'Patient search: first name', selector: 'input.patientSearch_firstName' },
    { key: 'patient.dateOfBirth', title: 'Patient search: date of birth', selector: 'input.patientSearch_dateOfBirth' },
    // Disabled until a patient is chosen: filled on the second Fill.
    { key: 'appointment.type', title: 'Service type', selector: 'select#serviceTypes' },
    { key: 'appointment.duration', title: 'Duration', selector: 'select#appointmentDuration' },
    { key: 'appointment.startTime', title: 'Time', selector: 'input#appointmentTime' },
    { key: 'appointment.note', title: 'Appointment note', selector: 'textarea#note' },
  ],
};
