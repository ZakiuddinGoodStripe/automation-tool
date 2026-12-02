# Architecture

ChartFill is a Chrome extension (WXT, Manifest V3, React) for Eyefinity Encompass, the practice's EHR. The EHR has
no API, so the extension works on its pages. It has no backend or database of its own. Its server is `dr-app-api`
(see the workspace map, `docs/architecture.md` in the parent folder (`D:/dr-priya`) for how the repos connect).

## What it does

1. **Fill from record** (exam form): **removed 2026-11-30** from the side panel, with its server client
   (`fetchValues`), demo data, API-key settings, undo and activity log. Exam data entry will get its own tab; the
   exam form config (`src/forms/examForm.config.ts`) and the fill engine (`src/capture/`) stay for it. Old
   contract: [api-contract.md](api-contract.md).
2. **Appointment sync.** Reads appointments from the Eyefinity calendar and, when the operator clicks Send,
   creates them as check-ins in `dr-app-api`. **Built.**
3. **Eyefinity tasks** (formerly Pending). Lists what waits for Eyefinity: bookings from `appointment-web` (ready at once; the card photo follows)
   and moves or cancels of visits already there. A booking: "Open slot and fill" picks the provider, opens the slot,
   searches the patient and fills the Add Appointment dialog (or Add New Patient form) for the operator to Save; "Check
   saved" finds the patient's new entry and posts the EHR id back. A move or cancel: the operator changes it in Eyefinity
   and "Confirm it's moved" / "Confirm it's cancelled" confirms it from the calendar. **Built**; open-slot, search and fill confirmed live (2026-11-30), the rest
   not yet run live. Step by step: the README, "Eyefinity tasks".
4. **Patient search for the web app.** `appointment-web` asks the extension for existing patients; it runs Eyefinity's
   own `Patient/Search` (read-only) in the operator's signed-in Eyefinity tab. **Built.**

## Design goals

- **Accuracy over automation.** Wrong data silently filled into a patient record is worse than none. A field
  that is missing, ambiguous or already has a value is skipped and flagged, never guessed or overwritten.
- **The server never sees the page.** It receives fixed keys and record ids; selectors stay in the browser.
- **The human is the last step.** The extension never submits a form.
- **Form-agnostic.** A known, finite list of form types, detected by URL route.
- **Little PHI in the browser.** Fill-from-record holds PHI only for one operation. Appointment data is sent
  only on Send. The activity log stores counts and timestamps, never values.

## Surfaces

| Piece | File | Role |
|---|---|---|
| Side panel | `entrypoints/sidepanel/` | Tabs: Eyefinity tasks, Appointments, Settings. Stays open beside the EHR |
| Content script | `entrypoints/content.ts` | Detects the form, captures it, applies fills and undo, relays calendar reads and patient searches |
| Page bridges | `entrypoints/page-bridge.content.ts`, `appointments-bridge.content.ts` | Run in the page's own world: refresh bootstrap-select widgets; read the calendar scheduler and run Eyefinity's own patient search and patient-summary reads |
| Web app bridge | `entrypoints/webapp-bridge.content.ts` | Runs on `appointment-web`'s pages (`ALLOWED_ORIGINS`: `https://scheduler.drpriya.com`, `http://localhost:5173`, `http://127.0.0.1:5173`); relays patient searches to the background, which forwards them to the open Eyefinity tab |
| Background worker | `entrypoints/background.ts` | The only place that calls a server and holds keys or tokens |

Settings and the activity log live in `chrome.storage.local`; the appointments sign-in token lives in
`chrome.storage.session` and is cleared when the browser closes. Server access is requested at runtime for the one
host the operator saves; it is never granted up front.

## Form registry (`src/forms/`)

Identifies which known form is open, by URL route (`detectForm.ts`, configs in `*.config.ts`, collected in
`registry.ts`). A config also lists the form's fixed keys (`{ key, label }` or selector-bound specs). Three exist:
`examForm` (Eyefinity "Edit Exam", `/Patient/NewExam`), `newAppointmentForm` (the calendar's Add Appointment dialog)
and `newPatientForm` (the Add New Patient form in the same dialog, told apart by a shown field via
`visibleSignature`). A claim form is not built.

## Schema capture (`src/capture/`)

The core of the current approach: scans the live page for every fillable
field and builds a JSON description of it, instead of relying on a
hand-written config.

```ts
interface CapturedField {
  key: string;              // derived from the resolved label, unique within the schema
  label: string;            // best-effort human label
  selector: string;         // CSS selector that resolves back to this exact element
  elementType: 'input' | 'select' | 'textarea';
  inputType?: string;       // input[type], when applicable
  currentValue: string;
  options?: { value: string; text: string }[]; // for <select>
}

interface CapturedSchema {
  formType: string | null;
  url: string;
  capturedAt: string;
  fields: CapturedField[];
  skipped: number;          // candidates dropped because no unique selector could be built
}
```

- `captureSchema.ts`: walks `input`/`select`/`textarea` elements, filters out
  non-fillable ones (hidden/submit/button inputs, anything not laid out /
  `offsetParent === null`), and builds one `CapturedField` per remaining
  element.
- `resolveLabel.ts`: best-effort label resolution - `<label for>`, then
  `aria-label`/`aria-labelledby`, then an enclosing `<label>`, then nearby
  row/cell text (common in table-based EHR grids like Eyefinity's Procedure
  Codes table), then placeholder/name/id, in that order.
- `generateSelector.ts`: prefers a unique `id`; otherwise builds a
  `tag:nth-of-type` path up a few ancestors. Checks element kind by
  `tagName`, not `instanceof`, so it isn't tied to a single DOM realm
  (matters for both iframes and testing).
- `slugify.ts`: turns a label into a stable, de-duplicated field key.
- All four are unit tested against real-ish markup fixtures (jsdom), including
  the "no `<label for>`, must fall back to row text" and "skip hidden fields"
  cases.

## The key contract (request, response, write-back)

The DB never sees the page. It sees fixed keys, and every value it returns is
joined back to a page field by that key.

- **Keys are defined in the form config** (`FormConfig.fields`: `{ key, label }`),
  not derived from page text, so a label change can't rename a key.
- **Capture** discovers fields at runtime, then `bindFields()` binds each key to
  exactly one field by label. A key that matches nothing (`missing`) or more
  than one field (`ambiguous`) is not bound and not sent. Nothing is guessed.
- **Request** (`FieldRequest`): `{ captureId, formType, context, keys[] }`.
  `context` (e.g. `patientId`) is read from URL params named in the config.
  No labels, selectors, or current values.
- **Local map**: the content script keeps `key -> field (selector)` in memory
  for that capture. Selectors never leave the browser.
- **Response** (`FieldResponse`): `{ captureId, values: { key: value | null } }`.
  Absent or null = no data; the field stays blank.
- **Write-back** (`planWriteBack`): rejects a response whose `captureId` doesn't
  match; writes only keys that were requested and bound; reports `noData` and
  `unexpected` keys instead of writing them.

## Binding by selector, drivers, and dependent fields

The Edit Exam page turned out to expose stable ids (`#provider`, `#chkDiabetes`) and
row hooks (`tr[data-row-type="exam|fitting|procedure|pqrs"]`, cells `.cptCodes`,
`.modifierCodes`). So `FieldSpec` may bind by `selector` (preferred) or `label`.
Selector-bound specs also reach fields capture skips, such as the row dependents,
which start disabled.

- **Order is part of the contract.** The page enables a row's modifiers only after its
  procedure code is set. Specs are bound, requested and written in config order, and the
  fill waits (up to 3 s) for a disabled field to enable, else reports `notReady`.
- **`driver: 'code'`** matches select options by their leading code
  (`92310` matches `92310 - CL Fit New`, never `92310.1 - ...`). The backend sends plain
  CPT and modifier codes; Eyefinity's internal option ids never leave the page. A code
  matching zero or several options is refused, not guessed.
- **Knockout-bound page.** Checkboxes are clicked (Knockout's `checked` binding listens
  for click). Selects get the native value plus `input`/`change`. bootstrap-select does not
  redraw on its own, so a MAIN-world script (`entrypoints/page-bridge.content.ts`) calls
  `selectpicker('refresh')` when asked. This bridge and the click/change behavior are
  unverified on the live page.
- **`driver: 'search'`** fills the diagnosis boxes A-L, whose options exist only after typing
  (min. 3 characters). It acts like a person: open the box, type the ICD-10 code, wait for the
  results, click the one whose text carries that exact code (dots and case ignored; `E11.9` never
  matches `E11.90`). Zero or several matches are refused with the reason shown. It clicks the
  result instead of calling widget internals, so the widget and the page's bindings update
  themselves. B-L are revealed/enabled only after the previous box is set, so keys are ordered
  A..L and the fill waits for each. Verified only against a simulated widget
  (`src/test/fakeSearchSelect.ts`), not the live one.
- **`driver: 'pointer'`** fills a procedure row's diagnosis list (`exam.diagnoses: ["A","B"]`, max 4).
  The page enables the list after the row's code is set and builds it from the diagnoses entered
  above, so the keys run diagnoses, then code, then pointers, then modifiers, and the fill waits
  (up to 2 s) for the letters to appear. Each letter is matched to the option it leads (`A - ...`);
  if the list shows only ICD codes it resolves the letter to the code being filled into that
  diagnosis box. A letter with no diagnosis behind it, or matching two options, is refused. The
  real list's format has not been seen; both layouts are tested against simulations only.
- Not covered yet: extra Procedure/PQRS rows.

## Fill (`src/capture/applyWrites.ts`)

Writes the planned values into the page: no-overwrite, per-field status (filled, already set, kept existing, not
found, invalid value, unsupported, not ready; plus no data for keys the server left empty), and undo (`undoWrites`,
library only; no screen uses it now). The Eyefinity tasks tab reaches it through the content script (`APPLY_FILL`).

## Appointment sync (`src/appointments/`, `src/api/sendAppointments.ts`)

The Appointments calendar is a DHTMLX Scheduler (`window.scheduler`) that holds full event objects but only loads the
week being viewed.

- `entrypoints/appointments-bridge.content.ts` (page world) steps the calendar week by week across the chosen range,
  waits for each week to load, collects the events, then returns the calendar to the week the operator was on.
- `src/appointments/appointments.ts` filters out non-appointments ("Closed", exceptions have no `PatientId`), takes
  names and times from structured fields, and parses the card text for exam type, age, insurances and status lines.
- `content.ts` relays `FETCH_APPOINTMENTS` between the side panel and the bridge (JSON strings in CustomEvents).
- **Send:** the operator signs in to `dr-app-api` as `FrontDesk` (role code, `POST /api/auth/login`), then
  `GET /api/patient-check-in/static-options` supplies the required payment mode and each appointment is posted as a
  check-in to `POST /api/patient-check-in/save`. Before that, the bridge reads each patient's summary from Eyefinity
  (read-only) so contact details and date of birth go with the check-in. The EHR's appointment id goes as
  `externalAppointmentId`, so resending updates the same check-in. Nothing is sent until the operator clicks Send.
- Scope: the resource selected in the calendar's Resource box (the doctor).

## Security notes

- Calls to a server happen from the background worker over HTTPS; the content script and side panel never see the key.
  Redirects are not followed.
- Keys and tokens are never in `chrome.storage.sync` and never hardcoded.
- Log field keys, never values.
- No claim of HIPAA compliance is made here; that is a conversation with whoever hosts `dr-app-api`.

## Known form types

| formType | Status | Notes |
|---|---|---|
| examForm | Config and fill tested against simulated widgets; no tab uses it now (exam data entry tab planned) | Eyefinity "Edit Exam" page. Several drivers verified only against simulated widgets (see above) |
| newAppointmentForm | Built from a read-only capture (2026-11-25); works live (2026-11-30) | Calendar "Add Appointment" dialog; fills the patient search and presses Search; picks a row only when it is the one row and name and date of birth match exactly (`pickRow.ts`). Filled from the Eyefinity tasks tab |
| newPatientForm | Built from a read-only capture (2026-11-28); works live (2026-11-30) | "Add New Patient" form in the same dialog; fill only, the operator saves |
| claimForm | not built | |
