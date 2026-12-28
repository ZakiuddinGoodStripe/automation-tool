// The existing patient's Demographics page (captured 2026-12-23, scripts/capture-patient-edit-readonly.js):
// reading it, deciding what may be written, and writing it.
import { toEhrDate, toEhrPhone } from '../appointments/pendingRequests';
import { notify, setNativeValue } from '../capture/domEvents';

export interface PatientValue {
  text?: string | null;
  line1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

export interface PatientUpdate {
  id: string;
  externalPatientId: string;
  firstName: string;
  lastName: string;
  field: 'phone' | 'email' | 'address' | 'name' | 'date_of_birth' | 'birth_sex' | 'phone_type' | 'referred_by' | 'language' | 'preferred_contact';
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
  // For all of these: null = the page has no such control, '' = blank or "Select".
  /** YYYY-MM-DD; text that is not a date is kept as it is. */
  dateOfBirth: string | null;
  /** female / male. */
  birthSex: string | null;
  /** Lower case. */
  phoneType: string | null;
  referredBy: string | null;
  language: string | null;
  /** Lower case. */
  preferredContact: string | null;
  race: string | null;
  ethnicity: string | null;
  /** What each drop-down (or radio group) offers, spelled as Eyefinity spells it. */
  choices: Partial<Record<ChoiceKey, string[]>>;
  /** Of the above, the controls that are greyed out. */
  locked: ChartKey[];
  /** Fields Eyefinity requires that the chart has empty: the usual reason it refuses to save. */
  emptyRequired: string[];
}

export type ChoiceKey = 'birthSex' | 'phoneType' | 'referredBy' | 'language' | 'preferredContact' | 'race' | 'ethnicity';
type TextKey = 'phone' | 'email' | 'address1' | 'address2' | 'city' | 'state' | 'zip' | 'firstName' | 'lastName';
export type ChartKey = TextKey | 'dateOfBirth' | ChoiceKey;

export type Plan =
  | { kind: 'already' }
  | { kind: 'write'; values: [ChartKey, string][] }
  | { kind: 'needs_you'; note: string };

const ID = 'patientDemographicsControl_';
const FIELD_ID: Record<TextKey, string> = { phone: 'primaryPhone', email: 'email', address1: 'address1', address2: 'address2', city: 'city', state: 'state', zip: 'zipCode', firstName: 'firstName', lastName: 'lastName' };
/** The drop-downs. Birth sex is found apart (see `sexControl`). */
const CHOICE_ID: Record<Exclude<ChoiceKey, 'birthSex'>, string> = { phoneType: 'primaryPhoneType', referredBy: 'referral', language: 'preferredLanguage', preferredContact: 'communicationPreference', race: 'race', ethnicity: 'ethnicity' };
const DECLINED = 'Declined to Specify';
/** Eyefinity's "bad phone / email / address" tick: about the old value, so it is cleared with it. */
const BAD_FLAG: Partial<Record<ChartKey, string>> = { phone: 'isBadPhonePrimary', email: 'isBadEmail', address1: 'isBadAddress' };
const REQUIRED: [string, string][] = [['referral', 'Referred By'], ['race', 'Race'], ['ethnicity', 'Ethnicity'], ['preferredLanguage', 'Preferred Language'], ['communicationPreference', 'Communication Preference']];
/** Eyefinity's street boxes take 35 characters each. */
const LINE_MAX = 35;

const el = <T extends Element>(doc: Document, name: string) => doc.getElementById(ID + name) as T | null;
const find = <T extends Element>(doc: Document, selector: string) => [...doc.querySelectorAll<T>(selector)];
/** Exactly one, or nothing: several possible controls are never guessed between. */
const only = <T>(list: T[]) => (list.length === 1 ? list[0]! : null);

// NOT VERIFIED against the real Demographics page: neither the date of birth box nor the sex control was in the capture.
// Found by the end of their id / name (as on the Add New Patient form); anything else than exactly one is "not there".
const dobBox = (doc: Document) => only(find<HTMLInputElement>(doc, `input[id^="${ID}"]`).filter((i) => /dateofbirth$/i.test(i.id)));
/** The sex control: a pair of M / F radios, or one drop-down. */
function sexControl(doc: Document): HTMLInputElement[] | HTMLSelectElement | null {
  const radios = find<HTMLInputElement>(doc, 'input[type="radio"]').filter((r) => /_sex$/i.test(r.name) && /^[mf]$/i.test(r.value));
  const selects = find<HTMLSelectElement>(doc, `select[id^="${ID}"]`).filter((s) => /(sex|gender)$/i.test(s.id));
  if (!radios.length) return only(selects);
  const [a, b] = radios;
  return !selects.length && radios.length === 2 && a!.name === b!.name && a!.value.toUpperCase() !== b!.value.toUpperCase() ? radios : null;
}
const choiceControl = (doc: Document, key: ChoiceKey) =>
  key === 'birthSex' ? sexControl(doc) : only(find<HTMLSelectElement>(doc, `select[id="${ID}${CHOICE_ID[key]}"]`));

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A drop-down option that says something: not blank and not "Select". */
const real = (o: HTMLOptionElement) => o.value !== '' && !/^(select)?$/i.test(clean(o.text));

function isoDate(value: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return m ? `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}` : value;
}

/** The chart on the page, or null while the page has not loaded the patient into it. */
export function readChart(doc: Document): Chart | null {
  const value = (name: string) => el<HTMLInputElement>(doc, name)?.value.trim() ?? '';
  const boxes = Object.values(FIELD_ID).map((name) => el(doc, name));
  if (boxes.some((b) => !b) || !value('firstName') || !value('lastName')) return null;
  const emptyRequired = REQUIRED.filter(([name]) => {
    const select = el<HTMLSelectElement>(doc, name);
    return !!select && ![...select.selectedOptions].some(real);
  }).map(([, label]) => label);
  const choices: Chart['choices'] = {};
  const locked: ChartKey[] = [];
  const choice = (key: ChoiceKey): string | null => {
    const control = choiceControl(doc, key);
    if (!control) return null;
    if (Array.isArray(control)) {
      choices[key] = ['Female', 'Male'];
      if (control.every((r) => r.disabled)) locked.push(key);
      const on = control.find((r) => r.checked);
      return on ? (on.value.toUpperCase() === 'F' ? 'female' : 'male') : '';
    }
    choices[key] = [...control.options].filter(real).map((o) => clean(o.text));
    if (control.disabled) locked.push(key);
    return [...control.selectedOptions].filter(real).map((o) => clean(o.text)).join(', ');
  };
  const dob = dobBox(doc);
  if (dob && (dob.disabled || dob.readOnly)) locked.push('dateOfBirth');
  const sex = choice('birthSex');
  return {
    dateOfBirth: dob ? isoDate(dob.value.trim()) : null,
    birthSex: sex === null ? null : /^m(ale)?$/i.test(sex) ? 'male' : /^f(emale)?$/i.test(sex) ? 'female' : sex.toLowerCase(),
    phoneType: choice('phoneType')?.toLowerCase() ?? null,
    referredBy: choice('referredBy'),
    language: choice('language'),
    preferredContact: choice('preferredContact')?.toLowerCase() ?? null,
    race: choice('race'),
    ethnicity: choice('ethnicity'),
    choices,
    locked,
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

/** The choice fields: the chart key and Eyefinity's name for the box. */
const CHOICE_FIELD = {
  birth_sex: ['birthSex', 'Sex'],
  phone_type: ['phoneType', 'Phone Type'],
  referred_by: ['referredBy', 'Referred By'],
  language: ['language', 'Preferred Language'],
  preferred_contact: ['preferredContact', 'Communication Preference'],
} as const;

const notFound = (label: string) => `Eyefinity's ${label} box was not found. Change it there yourself.`;
const greyed = (label: string) => `Eyefinity's ${label} box cannot be typed in. Change it there yourself.`;

/**
 * What to do with one change, given what the chart holds now. It is written only over the value the patient saw
 * (`from`) or over a blank: anything else was edited in Eyefinity meanwhile and is a person's decision.
 * `renamedTo`: the new name of a name change planned with this one, which the chart may already show.
 */
export function planUpdate(chart: Chart, u: PatientUpdate, renamedTo?: PatientValue): Plan {
  const needs = (note: string): Plan => ({ kind: 'needs_you', note });
  const named = (v: { firstName?: string | null; lastName?: string | null } | undefined) =>
    !!v && norm(chart.firstName) === norm(v.firstName) && norm(chart.lastName) === norm(v.lastName);

  if (u.field === 'name') {
    if (named(u.to)) return { kind: 'already' };
    if (!named(u.from)) return needs(`Eyefinity has ${chart.firstName} ${chart.lastName}, which was changed there.`);
    const first = u.to.firstName?.trim();
    const last = u.to.lastName?.trim();
    if (!first || !last) return needs('The new name is incomplete.');
    return { kind: 'write', values: [['firstName', first], ['lastName', last]] };
  }

  if (!named(u) && !named(renamedTo)) {
    return needs(`The chart is for ${chart.firstName} ${chart.lastName}, not ${u.firstName} ${u.lastName}.`);
  }

  if (u.field === 'date_of_birth') {
    const now = chart.dateOfBirth;
    const next = u.to.text ?? '';
    if (now === null) return needs(notFound('Date of Birth'));
    if (now === next) return { kind: 'already' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) return needs(`"${next}" is not a date of birth.`);
    if (now && now !== u.from.text) return needs(`Eyefinity has ${toEhrDate(now)}, which was changed there.`);
    if (chart.locked.includes('dateOfBirth')) return needs(greyed('Date of Birth'));
    return { kind: 'write', values: [['dateOfBirth', toEhrDate(next)]] };
  }

  if (u.field === 'birth_sex' || u.field === 'phone_type' || u.field === 'referred_by' || u.field === 'language' || u.field === 'preferred_contact') {
    const [key, label] = CHOICE_FIELD[u.field];
    const now = chart[key];
    if (now === null) return needs(notFound(label));
    if (norm(now) === norm(u.to.text)) return { kind: 'already' };
    if (now && norm(now) !== norm(u.from.text)) return needs(`Eyefinity has ${now}, which was changed there.`);
    if (chart.locked.includes(key)) return needs(greyed(label));
    const options = (chart.choices[key] ?? []).filter((o) => norm(o) === norm(u.to.text));
    if (options.length !== 1) return needs(`Eyefinity's ${label} list has no "${u.to.text}". Choose it there yourself.`);
    return { kind: 'write', values: [[key, options[0]!]] };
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
 * Eyefinity refuses to save a chart with Race or Ethnicity blank: set along with any other change, never over a value,
 * and left alone when the list has no "Declined to Specify".
 */
export function declinedFills(chart: Chart): [ChartKey, string][] {
  return (['race', 'ethnicity'] as const).flatMap((key): [ChartKey, string][] => {
    const option = chart.choices[key]?.find((o) => norm(o) === norm(DECLINED));
    return chart[key] === '' && option && !chart.locked.includes(key) ? [[key, option]] : [];
  });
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

/**
 * Types the values into the chart at a person's pace, so the page keeps up with them. Nothing is saved here.
 * `onChanged`: called with the selector of a changed drop-down, so its widget can redraw.
 */
export async function writeChart(
  doc: Document,
  values: [ChartKey, string][],
  sleep: (ms: number) => Promise<void>,
  onChanged?: (selector: string) => void,
): Promise<void> {
  const win = doc.defaultView!;
  const fire = (node: Element, type: string) => node.dispatchEvent(new win.Event(type, { bubbles: true }));
  for (const [key, value] of values) {
    if (key !== 'dateOfBirth' && !(key in FIELD_ID)) {
      await choose(doc, key as ChoiceKey, value, sleep, onChanged);
      continue;
    }
    const input = key === 'dateOfBirth' ? dobBox(doc) : el<HTMLInputElement>(doc, FIELD_ID[key as TextKey]);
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

/** Picks one drop-down option (by its exact text) or ticks one radio. */
async function choose(doc: Document, key: ChoiceKey, text: string, sleep: (ms: number) => Promise<void>, onChanged?: (selector: string) => void): Promise<void> {
  const control = choiceControl(doc, key);
  const cannot = () => new Error(`Eyefinity's ${key} box cannot be set.`);
  if (!control) throw cannot();
  if (Array.isArray(control)) {
    const radio = control.find((r) => r.value.toUpperCase() === text.charAt(0).toUpperCase());
    if (!radio || radio.disabled) throw cannot();
    if (radio.checked) return;
    await sleep(700);
    radio.click(); // pages bound with Knockout update their model on click, not on change
    if (!radio.checked) throw cannot();
    return;
  }
  const option = only([...control.options].filter((o) => real(o) && norm(o.text) === norm(text)));
  if (!option || control.disabled) throw cannot();
  if (option.selected && control.selectedOptions.length === 1) return;
  // Only ever filled in when blank: a value that loaded after the chart was read stays.
  if ((key === 'race' || key === 'ethnicity') && [...control.selectedOptions].some(real)) return;
  await sleep(700);
  if (control.multiple) for (const o of control.options) o.selected = o === option;
  else setNativeValue(control, option.value);
  notify(control);
  onChanged?.(`#${control.id}`);
}
