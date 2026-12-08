import type { FormConfig } from './types';

/**
 * Target: the "Add New Patient" form, which the "+ Patient" button opens INSIDE the same `#addApptModal` as the Add
 * Appointment dialog (the modal's content is swapped; both forms stay in the DOM).
 *
 * Bound to the real form, from a read-only capture on 2026-11-28. What it showed, and what follows from it:
 * - Ids carry a counter (`ui-id-8_firstName`) that changes every time the form opens, so ids are matched by suffix only.
 * - The hidden patient SEARCH boxes end in the same suffixes (`ui-id-6_firstName`, `_lastName`, `_dateOfBirth`,
 *   `_zipCode`), so those four selectors exclude the `patientSearch_*` class. Every selector must resolve to exactly one
 *   element in the whole page, or the key is reported ambiguous and never written.
 * - The form is told apart from the appointment dialog by a SHOWN primary-phone box, not by presence.
 * - Birth sex is a radio group whose radios share one id: bound by name and value (the M radio names the group; the
 *   value, "M" or "F", picks which).
 * - Left alone on purpose: SSN, HIPAA, MRN (the EHR assigns it), provider and home office (pre-filled), the hidden
 *   `loginName` / `password` boxes, and the `rsp*` responsible-party form.
 * - The operator clicks Eyefinity's own Save. Nothing here presses it.
 */
const id = (suffix: string) => `[id^="ui-id-"][id$="_${suffix}"]`;
const notSearch = ':not([class*="patientSearch_"])';

export const newPatientFormConfig: FormConfig = {
  formType: 'newPatientForm',
  match: { urlPattern: 'pm\\.eyefinity\\.com/.*[Cc]alendar', visibleSignature: `input${id('primaryPhone')}` },
  fields: [
    { key: 'newPatient.title', title: 'Salutation', selector: `select${id('title')}` },
    { key: 'newPatient.firstName', title: 'First name', selector: `input${id('firstName')}${notSearch}` },
    { key: 'newPatient.middleInitial', title: 'Middle initial', selector: `input${id('middleInitial')}` },
    { key: 'newPatient.lastName', title: 'Last name', selector: `input${id('lastName')}${notSearch}` },
    { key: 'newPatient.suffix', title: 'Suffix', selector: `select${id('suffix')}` },
    { key: 'newPatient.preferredName', title: 'Preferred name', selector: `input${id('nickName')}` },
    { key: 'newPatient.address1', title: 'Address 1', selector: `input${id('address1')}` },
    { key: 'newPatient.address2', title: 'Address 2', selector: `input${id('address2')}` },
    { key: 'newPatient.zip', title: 'ZIP', selector: `input${id('zipCode')}${notSearch}` },
    { key: 'newPatient.city', title: 'City', selector: `input${id('city')}` },
    { key: 'newPatient.state', title: 'State', selector: `input${id('state')}` },
    { key: 'newPatient.country', title: 'Country', selector: `select${id('country')}` },
    { key: 'newPatient.phone', title: 'Primary phone', selector: `input${id('primaryPhone')}` },
    // No "Select" placeholder: it starts on Mobile, a default, so the desk's answer replaces it.
    { key: 'newPatient.phoneType', title: 'Phone type', selector: `select${id('primaryPhoneType')}`, overwriteDefault: true },
    { key: 'newPatient.email', title: 'Email', selector: `input${id('email')}` },
    { key: 'newPatient.dateOfBirth', title: 'Date of birth', selector: `input${id('dateOfBirth')}${notSearch}` },
    { key: 'newPatient.birthSex', title: 'Birth sex', selector: 'input[type="radio"][name$="_sex"][value="M"]' },
    // Required (MU) drop-downs, from the read-only capture of 2026-12-07. Matched by the option's exact text, which the
    // web app stores spelled as Eyefinity spells it; an older request's other wording is refused, never guessed. Race is
    // a multi-select; one race is picked.
    { key: 'newPatient.referredBy', title: 'Referred by', selector: `select${id('referral')}` },
    { key: 'newPatient.language', title: 'Preferred language', selector: `select${id('preferredLanguage')}` },
    { key: 'newPatient.race', title: 'Race', selector: `select${id('race')}` },
    { key: 'newPatient.ethnicity', title: 'Ethnicity', selector: `select${id('ethnicity')}` },
    // Communication Preferences (MU): choices Email / Mail / Phone, matched by text like the lists above.
    { key: 'newPatient.preferredContact', title: 'Preferred contact method', selector: `select${id('communicationPreference')}` },
  ],
};
