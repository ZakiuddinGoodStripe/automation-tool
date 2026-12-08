# Fill-from-record API contract (draft v1)

**Status: retired 2026-11-30.** The Fill tab, its client (`fetchValues`) and the local mock (`npm run mock-api`) were
removed from the extension; nothing calls this endpoint. Kept for reference for the planned exam data-entry tab.

What ChartFill needs from the server. One endpoint. ChartFill reads the
exam page, asks for the values of a fixed list of fields, and fills what comes back.
The operator reviews and saves; ChartFill never saves or submits.

## Endpoint

`POST {configured URL}` over **HTTPS**, JSON in and out.

| Header | Value |
|---|---|
| `Authorization` | `Bearer <API key>` |
| `Content-Type` | `application/json` |
| `Accept` | `application/json` |

Redirects are not followed (the key must never travel to another host). No cookies are sent.

## Request

```json
{
  "captureId": "9f2c0c1e-6b5a-4d0e-9d0a-2f6d3a1b7e11",
  "formType": "examForm",
  "context": { "patientId": "3717251", "examId": "0" },
  "keys": ["provider", "diagnosis.A", "diagnosis.B", "diagnosis.C", "diagnosis.D", "diagnosis.E",
           "diagnosis.F", "diagnosis.G", "diagnosis.H", "diagnosis.I", "diagnosis.J", "diagnosis.K",
           "diagnosis.L", "exam.cpt", "exam.diagnoses", "exam.modifiers", "fitting.cpt",
           "fitting.diagnoses", "fitting.modifiers",
           "procedure.cpt", "procedure.diagnoses", "procedure.modifiers", "pqrs.cpt", "pqrs.modifiers",
           "dilationPerformed", "preDiabetes", "diabetes", "diabeticRetinopathy",
           "highCholesterol", "hypertension", "abnormalPupil", "arcus", "armd",
           "cataract", "glaucoma", "pcpForm"]
}
```

- `captureId` identifies this request. **Echo it back.** ChartFill discards any answer whose
  `captureId` differs.
- `context` holds record identifiers read from the page URL. Today that is the **Eyefinity**
  patient and exam ids. How these map to the hospital's own patient identifier is open (see below).
- `keys` is the list of fields wanted, in the order they will be filled. Nothing else about the
  page is sent: no labels, no selectors, no current field values, no patient name or date of birth.
- `formType: "connectionTest"` with empty `context` and `keys` is a connectivity check from the
  Settings screen. Answer it with `200` and `{ "captureId": ..., "values": {} }`.

## Response (`200`)

```json
{
  "captureId": "9f2c0c1e-6b5a-4d0e-9d0a-2f6d3a1b7e11",
  "values": {
    "provider": "Dr. Priya Bhuta",
    "diagnosis.A": "H40.1131",
    "diagnosis.B": "E11.9",
    "exam.cpt": "92004",
    "exam.diagnoses": ["A", "B"],
    "exam.modifiers": ["25"],
    "fitting.cpt": "92310",
    "fitting.modifiers": null,
    "procedure.cpt": "92134",
    "procedure.modifiers": ["RT"],
    "dilationPerformed": "Yes",
    "diabetes": true,
    "pcpForm": null
  }
}
```

- Each value is a **string**, a **boolean**, a **list of strings**, or **`null`**.
- **`null` or an absent key means "no data"**: the field stays blank. Never send `""` for "unknown".
- Keys that were not requested are ignored.

### Field values

| Key | Value | Notes |
|---|---|---|
| `provider` | Provider's full name | Must match the name in Eyefinity exactly, e.g. `Dr. Priya Bhuta` |
| `diagnosis.A` to `diagnosis.L` | One ICD-10-CM code, e.g. `"H40.1131"` | Dots optional. The page only reveals each box after the one before it is filled, so **send A, then B, then C with no gaps**; a code sent without its predecessor is reported as "Not ready". The letter is the pointer procedure rows use. The code must match exactly one result in Eyefinity's search, otherwise it is refused and flagged. |
| `exam.cpt`, `fitting.cpt`, `procedure.cpt`, `pqrs.cpt` | Plain code, e.g. `"92004"` | Matched against the code at the start of Eyefinity's option text. A code that matches no option, or more than one, is refused and flagged to the operator, never guessed. |
| `exam.diagnoses`, `fitting.diagnoses`, `procedure.diagnoses` | List of pointer **letters**, e.g. `["A","B"]` | Which of the diagnoses above this row bills against. At most 4. Each letter must have a diagnosis filled (`diagnosis.A` ...), or it is refused and flagged. Send these together with the matching `diagnosis.*` and the row's `*.cpt` (the page enables the list only after the code is set). The PQRS row has none. |
| `exam.modifiers`, `fitting.modifiers`, `procedure.modifiers` | List of plain modifier codes, e.g. `["25","RT"]` | At most 4. |
| `pqrs.modifiers` | List with one code, e.g. `["1P"]` | |
| `dilationPerformed` | `"Yes"` or `"No"` (or `"No (reason on file)"`) | |
| `preDiabetes`, `diabetes`, `diabeticRetinopathy`, `highCholesterol`, `hypertension`, `abnormalPupil`, `arcus`, `armd`, `cataract`, `glaucoma`, `pcpForm` | `true` / `false` | `true` ticks the box. `false` never unticks a box the operator already ticked. |

Fields that already hold a different value on the page are **never overwritten**; they are shown
to the operator as "Kept existing".

## Errors

| HTTP | Meaning | Shown to the operator |
|---|---|---|
| `401`, `403` | Bad or revoked API key | "The hospital system rejected the API key." |
| `404` | No data for this record | "The hospital system has no data for this record." |
| `5xx` | Server problem | "The hospital system reported an error (HTTP 503)." |
| other `4xx` | Request refused | "... refused the request (HTTP 422)." |
| no answer in 15 s | | "... did not answer within 15 seconds." |

Error bodies are not shown to the operator, so they may contain a code for your logs but should
carry no patient data.

## Planned, not in v1

- Extra Procedure and PQRS rows.
- A batch call returning today's patients, so the operator can work down a list.

## Open questions for the hospital team

1. **Patient identity.** `context.patientId` is Eyefinity's id. Does the hospital system store it,
   or must it match on name and date of birth? (If matching on those, ChartFill would send them,
   which changes the "no patient identifiers beyond record ids" property above.)
2. Authentication: is a static bearer key acceptable, or is OAuth/mTLS required?
3. Can the endpoint be reached from the clinic workstations' browsers (network, firewall, allow-list)?
4. Provider names: confirmed to match Eyefinity exactly. Who maintains that if they diverge?

## Trying it without the server

`npm run mock-api` starts a local server that implements this contract
(`http://localhost:8787/chartfill`, key `demo-key`; it knows patient `3717251`). In ChartFill
Settings choose **Live**, enter that URL and key, save, then **Test connection**.

---

# Appointment sync

Not part of this contract. The extension sends appointments to `dr-app-api` as check-ins, using that API's own
Extension-role session (handed over by the web app, see "Web app link" below; the extension has no sign-in of its own; bearer token;
every call below is refused with 403 for any other role, see `app-api/docs/auth.md` "Roles per route"), then
`GET /api/patient-check-in/static-options` (to pick the required `paymentMode`) and one `POST /api/patient-check-in/sync`
with the whole read: `{ from, to, appointments }` (`from`/`to` `yyyy-MM-dd`, each appointment the `/save` body with the EHR
appointment id as `externalAppointmentId`, the EHR patient id as `externalPatientId` and the calendar resource (provider column) id as `ehrResourceId` and the provider's name as the Resource box shows it as `ehrProvider` (only when it shows exactly one; the calendar loads one provider at a time), each omitted when unknown, without `status`, which the server ignores). The background runs it on a `chrome.alarms` timer every 5
minutes as a job in the runner's queue, so it never overlaps a booking task and needs no side panel; it skips a turn while a booking is
in progress. The server records each committed sync, and the web app and iPad show its age (`GET /api/patient-check-in/sync/latest`). The server treats the range as complete: `Scheduled` visits in the range that are
missing from it are marked removed (kept, left out of the day's list) and come back if a later read lists them; a `scheduled` booking request whose appointment Eyefinity shows at another date or time (24h `HH:mm`) takes that slot. So a read with incomplete weeks is never sent. Answer `{ received, saved, removed, failed, checkInIds }`.
The sync never overwrites what the patient confirmed at check-in once a visit is past `Scheduled`. The Pending tab uses the same session for
`GET /api/appointment-requests?status=approved` and `POST /api/appointment-requests/{id}/scheduled` (body `{ externalAppointmentId, confirmation?, slot }`, where `slot` is the request's `appointment` `{ type, provider, date, startTime, endTime }` exactly as the extension filled it; the service turns a slot that staff changed meanwhile into a move task, and a request cancelled meanwhile into a cancel task). Before each run on an `approved` request (before any slot is opened) the runner calls
`POST /api/appointment-requests/{id}/claim` with `{ clientId }`, a random id kept once per browser in `storage.local`
(`chartfill.clientId`). **200**: go on (the 10-minute lease is renewed). **409**: another browser is booking it (or it is no longer
`approved`); the runner stops with a note and opens nothing. 404: the request is gone. See
`app-api/docs/api.md` and `app-api/docs/auth.md` in the parent folder, and `src/api/sendAppointments.ts`,
`src/api/pendingRequests.ts`.

## Eyefinity login

`GET /api/eyefinity-login` with the Extension bearer token: `200 { officeId, username, password }` (not cached), or **503** when
the service has none set. Used once by the background when Eyefinity's sign-in page loads just after Sync Eyefinity; typed into
the page, never stored. Full description: `app-api/docs/api.md`, "Eyefinity login".

## Web app link (one sign-in)

Staff sign in to the web app only. The web app calls `POST /api/auth/extension-session` (its own staff token) and gets an
Extension-role session token, same shape as `/login`. It hands that token to the extension through the page bridge
(`webapp-bridge.content.ts`, page source `drpriya-web`, replies source `chartfill`, `id` echoed):

- `LINK_STATUS` -> `LINK_STATUS_RESULT` `{ ok: true, linked }` (`linked` = the background holds a token).
- `LINK { token }` -> `LINK_RESULT` `{ ok: true }`. The token must be a non-empty string of at most 200 characters, else
  `{ ok: false, error: 'The request was malformed.' }`. The background accepts it only from a content script on an allowed
  web-app origin, keeps it in `chrome.storage.session`, then behaves as after Sync Eyefinity: keeps Eyefinity open and signed in
  (unfocused window), and syncs at once and every 5 minutes.
- `UNLINK` -> `UNLINK_RESULT` `{ ok: true }`. The background calls `POST /api/auth/logout` with the bearer token (204; errors
  ignored), forgets the token and stops keeping Eyefinity connected. The Eyefinity window is left open.

The extension has no code sign-in of its own any more. Without a linked token the panel says "Not connected"; signing in to the web app
(or reloading its page while signed in) links it again. The panel's Connect button (shown only while a web-app tab is open) reloads and focuses that tab; the bridge reports its tab with `WEBAPP_TAB` on load and the background remembers the tab ids in `chrome.storage.session`, so no tab-URL permission is needed. The token is never logged.
