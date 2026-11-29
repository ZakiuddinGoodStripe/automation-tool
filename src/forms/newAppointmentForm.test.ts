// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { captureSchema } from '../capture/captureSchema';
import { bindSpecs } from '../capture/bindFields';
import { buildRequest } from '../capture/buildRequest';
import { planWriteBack } from '../capture/planWriteBack';
import { applyWrites } from '../capture/applyWrites';
import { detectForm } from './detectForm';
import { formRegistry } from './registry';
import { newAppointmentFormConfig as config } from './newAppointmentForm.config';
import { toFormValues, type PendingRequest } from '../appointments/pendingRequests';

// The structure below is taken from a read-only capture of the real Eyefinity "Add Appointment" dialog
// (ids, classes, option wording): the patient SEARCH boxes with `patientSearch_*` classes, a service-type
// dropdown that is disabled until a patient is chosen, a Duration dropdown (not an end time), a time box the
// calendar slot fills in, and a note. Only the field structure is real; there is no patient data in it.
const dialog = (opts: { lastNameTwice?: boolean; time?: string } = {}) => `
  <div class="modal">
    <input class="form-control patientSearch_lastName" id="ui-id-6_lastName" type="text">
    ${opts.lastNameTwice ? '<input class="form-control patientSearch_lastName" id="ui-id-9_lastName" type="text">' : ''}
    <input class="form-control patientSearch_firstName" id="ui-id-6_firstName" type="text">
    <input class="form-control patientSearch_dateOfBirth" id="ui-id-6_dateOfBirth" type="text" placeholder="mm/dd/yyyy">
    <button id="search">Search</button>
    <ul id="results"><li><a id="candidate" href="#">A possible match</a></li></ul>
    <select id="serviceTypes" disabled>
      <option value="">Select</option>
      <option value="1">Comprehensive Exam - New</option>
      <option value="2">Comprehensive Exam - Existing</option>
      <option value="3">92310 -CL Fit - Sph</option>
    </select>
    <select id="appointmentDuration">
      <option value="">Select</option>
      <option value="25">25 min.</option>
      <option value="30">30 min.</option>
      <option value="120">120 min.</option>
    </select>
    <input id="appointmentTime" type="text" value="${opts.time ?? '9:00 AM'}">
    <textarea id="note" placeholder="Enter appointment note..."></textarea>
    <button id="save">Save</button>
    <button id="cancel">Cancel</button>
  </div>`;

const request: PendingRequest = {
  id: 'r1',
  patient: { firstName: 'Ann', lastName: 'Lee', email: 'ann@example.com', phone: '5551112222' },
  appointment: { type: 'Comprehensive Exam - New', provider: 'Bhuta, Priya', date: '2026-12-01', startTime: '09:00', endTime: '09:30' },
  intake: {
    dateOfBirth: '1990-01-05',
    reasonForVisit: 'Annual exam',
    medicalInsurance: { company: '', memberId: '' },
    visionInsurance: { company: 'VSP', memberId: 'X1' },
  },
};

// jsdom has no layout, so every element reports offsetParent null and capture would skip all fields. Stub it
// the way captureSchema.test.ts does, so visible-field filtering behaves like a browser.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return document.body;
    },
  });
});

/** One press of "Fill into EHR": capture, bind, plan, write. Returns what happened and what was clicked. */
async function fill(r: PendingRequest = request) {
  const schema = captureSchema(document, config.formType);
  const { bound, missing, ambiguous } = bindSpecs(document, schema, config.fields);
  const req = buildRequest('cap', config.formType, {}, bound.keys());
  const plan = planWriteBack(req, bound, { captureId: 'cap', values: toFormValues(r) });
  const applied = await applyWrites(document, plan.writes, { waitEnabledMs: 30 });
  const status = (key: string) => applied.results.find((x) => x.key === key)?.status;
  return { missing, ambiguous, results: applied.results, status };
}
const val = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
const shown = (id: string) => (document.getElementById(id) as HTMLSelectElement).selectedOptions[0]?.text;

describe('new appointment form (real dialog structure)', () => {
  it('is found on the calendar page only when the dialog markup is there, and not on the exam page', () => {
    document.body.innerHTML = dialog();
    expect(detectForm(formRegistry, 'https://pm.eyefinity.com/Appointments/Calendar', document)?.formType).toBe('newAppointmentForm');
    expect(detectForm(formRegistry, 'https://pm.eyefinity.com/Patient/NewExam?id=1', document)?.formType).toBe('examForm');
    document.body.innerHTML = '<p>another page</p>';
    expect(detectForm(formRegistry, 'https://pm.eyefinity.com/Appointments/Calendar', document)).toBeUndefined();
  });

  it('first Fill: fills the patient search and what is open, and reports the disabled service type as not ready', async () => {
    document.body.innerHTML = dialog();
    const { missing, ambiguous, status } = await fill();

    expect(val('ui-id-6_lastName')).toBe('Lee');
    expect(val('ui-id-6_firstName')).toBe('Ann');
    expect(val('ui-id-6_dateOfBirth')).toBe('01/05/1990');
    expect(shown('appointmentDuration')).toBe('30 min.');
    expect(val('note')).toBe('Reason: Annual exam\nVision: VSP X1');

    expect(status('appointment.type')).toBe('notReady');
    expect(shown('serviceTypes')).toBe('Select'); // never forced
    expect(status('appointment.startTime')).toBe('unchanged'); // the slot already filled it in
    expect(missing).toEqual([]);
    expect(ambiguous).toEqual([]);
  });

  it('second Fill, once a patient is chosen: completes the service type and leaves the rest alone', async () => {
    document.body.innerHTML = dialog();
    await fill();
    (document.getElementById('serviceTypes') as HTMLSelectElement).disabled = false; // the operator chose a patient
    const { status } = await fill();

    expect(shown('serviceTypes')).toBe('Comprehensive Exam - New');
    expect(status('appointment.type')).toBe('filled');
    expect(status('patient.lastName')).toBe('unchanged');
    expect(status('appointment.duration')).toBe('unchanged');
  });

  it('never picks a patient, never presses Search, Save or Cancel', async () => {
    document.body.innerHTML = dialog();
    const clicked: string[] = [];
    document.querySelectorAll('button, a').forEach((el) => el.addEventListener('click', () => clicked.push(el.id)));
    await fill();
    (document.getElementById('serviceTypes') as HTMLSelectElement).disabled = false;
    await fill();

    expect(clicked).toEqual([]);
  });

  it('keeps a time the slot already set that differs from the request, so the operator sees the mismatch', async () => {
    document.body.innerHTML = dialog({ time: '10:15 AM' });
    const { results, status } = await fill();

    expect(val('appointmentTime')).toBe('10:15 AM');
    expect(status('appointment.startTime')).toBe('kept');
    expect(results.find((x) => x.key === 'appointment.startTime')?.value).toBe('10:15 AM');
  });

  it('never overwrites a name the operator already typed', async () => {
    document.body.innerHTML = dialog();
    (document.getElementById('ui-id-6_lastName') as HTMLInputElement).value = 'Smith';
    const { status } = await fill();

    expect(val('ui-id-6_lastName')).toBe('Smith');
    expect(status('patient.lastName')).toBe('kept');
  });

  it('refuses a service the dropdown does not offer instead of picking another', async () => {
    document.body.innerHTML = dialog();
    (document.getElementById('serviceTypes') as HTMLSelectElement).disabled = false;
    const { status } = await fill({ ...request, appointment: { ...request.appointment, type: 'Telehealth Visit' } });

    expect(status('appointment.type')).toBe('invalid');
    expect(shown('serviceTypes')).toBe('Select');
  });

  it('leaves the duration blank when the length is not one the dropdown offers', async () => {
    document.body.innerHTML = dialog();
    const { results } = await fill({ ...request, appointment: { ...request.appointment, endTime: '09:07' } });

    expect(results.some((x) => x.key === 'appointment.duration')).toBe(false);
    expect(shown('appointmentDuration')).toBe('Select');
  });

  it('does not bind a search box that exists twice', async () => {
    document.body.innerHTML = dialog({ lastNameTwice: true });
    const { ambiguous } = await fill();

    expect(ambiguous).toContain('patient.lastName');
    expect(val('ui-id-6_lastName')).toBe('');
    expect(val('ui-id-9_lastName')).toBe('');
  });
});
