// The existing patient's Demographics page (captured 2026-12-23, scripts/capture-patient-edit-readonly.js):
// reading it, deciding what may be written, and writing it.
import { toEhrPhone } from '../appointments/pendingRequests';

export interface PatientValue {
  text?: string | null;
  line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

export interface PatientUpdate {
  id: string;
  externalPatientId: string;
  firstName: string;
  lastName: string;
  field: 'phone' | 'email' | 'address';
  from: PatientValue;
  to: PatientValue;
}

export interface Chart {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  /** Fields Eyefinity requires that the chart has empty: the usual reason it refuses to save. */
  emptyRequired: string[];
}

export type ChartKey = 'phone' | 'email' | 'address1' | 'address2' | 'city' | 'state' | 'zip';

export type Plan =
  | { kind: 'already' }
  | { kind: 'write'; values: [ChartKey, string][] }
  | { kind: 'needs_you'; note: string };

const ID = 'patientDemographicsControl_';
const FIELD_ID: Record<ChartKey, string> = { phone: 'primaryPhone', email: 'email', address1: 'address1', address2: 'address2', city: 'city', state: 'state', zip: 'zipCode' };
/** Eyefinity's "bad phone / email / address" tick: about the old value, so it is cleared with it. */
const BAD_FLAG: Partial<Record<ChartKey, string>> = { phone: 'isBadPhonePrimary', email: 'isBadEmail', address1: 'isBadAddress' };
const REQUIRED: [string, string][] = [['referral', 'Referred By'], ['race', 'Race'], ['ethnicity', 'Ethnicity'], ['preferredLanguage', 'Preferred Language'], ['communicationPreference', 'Communication Preference']];
/** Eyefinity's street boxes take 35 characters each. */
const LINE_MAX = 35;

const el = <T extends Element>(doc: Document, name: string) => doc.getElementById(ID + name) as T | null;

/** The chart on the page, or null while the page has not loaded the patient into it. */
export function readChart(doc: Document): Chart | null {
  const value = (name: string) => el<HTMLInputElement>(doc, name)?.value.trim() ?? '';
  const boxes = Object.values(FIELD_ID).map((name) => el(doc, name));
  if (boxes.some((b) => !b) || !value('firstName') || !value('lastName')) return null;
  const emptyRequired = REQUIRED.filter(([name]) => {
    const select = el<HTMLSelectElement>(doc, name);
    return !!select && ![...select.selectedOptions].some((o) => o.value && !/^select$/i.test(o.text.trim()));
  }).map(([, label]) => label);
  return {
    firstName: value('firstName'),
    lastName: value('lastName'),
    phone: value('primaryPhone'),
    email: value('email'),
    address1: value('address1'),
    address2: value('address2'),
    city: value('city'),
    state: value('state'),
    zip: value('zipCode'),
    emptyRequired,
  };
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const zip5 = (s: string | null | undefined) => norm(s).slice(0, 5);
const street = (c: Chart) => [c.address1, c.address2].filter(Boolean).join(', ');

const sameAddress = (c: Chart, v: PatientValue) =>
  norm(street(c)) === norm(v.line1) && norm(c.city) === norm(v.city) && norm(c.state) === norm(v.state) && zip5(c.zip) === zip5(v.zip);

/** The street for Eyefinity's two boxes, or null when it cannot be split to fit. */
function streetLines(line: string): [string, string] | null {
  if (line.length <= LINE_MAX) return [line, ''];
  const cut = line.lastIndexOf(', ');
  const [first, second] = [line.slice(0, cut), line.slice(cut + 2)];
  return cut > 0 && first.length <= LINE_MAX && second.length <= LINE_MAX ? [first, second] : null;
}

/**
 * What to do with one change, given what the chart holds now. It is written only over the value the patient saw
 * (`from`) or over a blank: anything else was edited in Eyefinity meanwhile and is a person's decision.
 */
export function planUpdate(chart: Chart, u: PatientUpdate): Plan {
  const needs = (note: string): Plan => ({ kind: 'needs_you', note });
  if (norm(chart.firstName) !== norm(u.firstName) || norm(chart.lastName) !== norm(u.lastName)) {
    return needs(`The chart is for ${chart.firstName} ${chart.lastName}, not ${u.firstName} ${u.lastName}.`);
  }

  if (u.field === 'phone') {
    const now = digits(chart.phone);
    const next = digits(u.to.text);
    if (now === next) return { kind: 'already' };
    if (next.length !== 10) return needs(`"${u.to.text}" is not a 10-digit phone number.`);
    if (now && now !== digits(u.from.text)) return needs(`Eyefinity has ${chart.phone}, which was changed there.`);
    return { kind: 'write', values: [['phone', toEhrPhone(u.to.text!)]] };
  }

  if (u.field === 'email') {
    const now = norm(chart.email);
    if (now === norm(u.to.text)) return { kind: 'already' };
    if (now && now !== norm(u.from.text)) return needs(`Eyefinity has ${chart.email}, which was changed there.`);
    return { kind: 'write', values: [['email', u.to.text!.trim()]] };
  }

  if (sameAddress(chart, u.to)) return { kind: 'already' };
  if (chart.address1 && !sameAddress(chart, u.from)) return needs(`Eyefinity has ${street(chart)}, ${chart.city} ${chart.state} ${chart.zip}, which was changed there.`);
  // ZIP first: the page may fill city and state from it, and ours are written after.
  const values: [ChartKey, string][] = [['zip', u.to.zip!.trim()], ['city', u.to.city!.trim()], ['state', u.to.state!.trim()]];
  if (norm(street(chart)) !== norm(u.to.line1)) {
    const lines = streetLines(u.to.line1!.trim());
    if (!lines) return needs('The street is too long for Eyefinity. Type it there yourself.');
    values.push(['address1', lines[0]], ['address2', lines[1]]);
  }
  return { kind: 'write', values };
}

/**
 * The chart's Save button once it can be clicked, or why it cannot. `isShown` is the page's own visibility test.
 */
export function saveButton(doc: Document, isShown: (el: HTMLElement) => boolean): HTMLButtonElement | string {
  const all = [...doc.querySelectorAll<HTMLButtonElement>('#btnSave')];
  if (!all.length) return "Eyefinity's Save button is not on the chart.";
  const visible = all.filter(isShown);
  if (!visible.length) return "Eyefinity's Save button is hidden.";
  return visible.find((b) => !b.disabled && !b.classList.contains('disabled')) ?? "Eyefinity's Save button stayed greyed out.";
}

/** Types the values into the chart at a person's pace, so the page keeps up with them. Nothing is saved here. */
export async function writeChart(doc: Document, values: [ChartKey, string][], sleep: (ms: number) => Promise<void>): Promise<void> {
  const win = doc.defaultView!;
  const fire = (node: Element, type: string) => node.dispatchEvent(new win.Event(type, { bubbles: true }));
  for (const [key, value] of values) {
    const input = el<HTMLInputElement>(doc, FIELD_ID[key]);
    if (!input || input.disabled || input.readOnly) throw new Error(`Eyefinity's ${key} box cannot be typed in.`);
    if (input.value === value) continue;
    await sleep(700); // a look at the next box
    input.focus();
    input.value = '';
    for (const char of value) {
      fire(input, 'keydown');
      input.value += char;
      fire(input, 'input');
      fire(input, 'keyup');
      await sleep(90);
    }
    // The page's own formatting may have changed it on the way.
    if (input.value !== value) input.value = value;
    fire(input, 'change');
    input.blur();
    const flag = BAD_FLAG[key] ? el<HTMLInputElement>(doc, BAD_FLAG[key]!) : null;
    if (flag?.checked) flag.click();
    if (key === 'zip') await sleep(2500); // Eyefinity looks the ZIP up
  }
}
