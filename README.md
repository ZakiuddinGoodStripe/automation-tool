# Automation Extension

ChartFill: a Chrome extension that carries the front desk's bookings, moves and cancels into Eyefinity (tab
"Eyefinity tasks"), reads the Eyefinity calendar and sends it to the server (tab "Appointments"), and leaves a person
to review and click Save. It never submits a form itself.

See [docs/architecture.md](docs/architecture.md) for the full design: the form registry, runtime schema capture,
the fill engine, appointment sync, and security notes.

## Stack

- [WXT](https://wxt.dev) (Manifest V3, Vite-based) + React + TypeScript
- Vitest for unit tests, Playwright for end-to-end form-fill verification (planned)

## Development

```bash
npm install
npm run dev      # loads the extension in a dev browser with HMR
npm run build    # production build -> .output/chrome-mv3
npm run compile  # typecheck only
```

## Backends

The server connections go to the `dr-app-api` repo (the sibling Flutter iPad app uses the same API); patient search
goes to Eyefinity itself. Overview of all the repos: the workspace map, `docs/architecture.md` in the parent folder (`D:/dr-priya`).

- **Appointment sync (built):** Appointments tab, Send. Settings holds the `dr-app-api` URL; there is no sign-in here: the Dr. Priya web app links
  the extension when staff sign in to it (the session token lives in `chrome.storage.session`; when the panel says "Not connected", press Connect (shown when a web-app tab is open: it reloads that tab, so the web app links the extension) or sign in to the web app). Chrome asks you
  to allow that one host. See `src/api/sendAppointments.ts` and `app-api/docs/auth.md` in the parent folder.
- **Eyefinity tasks (built; parts not yet run live):** the Eyefinity tasks tab (first tab, opened by default, with a count; formerly "Pending") lists what waits for Eyefinity
  (`GET /api/appointment-requests?status=approved,move_in_ehr,cancel_in_ehr`), grouped by day in time order, refreshed
  every minute. Bookings go into the EHR as soon as the desk makes them; the patient's card photo follows on its own.
  - **A booking:** with Appointments > Calendar open, **Open slot and fill** picks the provider in the Resource box,
    notes the patient's visits that day, opens the slot, fills the Add Appointment dialog's patient search and presses
    Search. No rows and a new patient: it presses "+ Patient" and fills the Add New Patient form; when the operator saves
    it and the form closes, it carries on with the appointment by itself. Exactly one row with the same last name, first
    name and date of birth: it picks that row (`src/patientSearch/pickRow.ts`). Anything else: the operator picks. The
    operator clicks Eyefinity's Save. **Confirm it's saved** then finds the patient's new entry that day (by chart id for an
    existing patient, so a changed time or a spelling difference does not hide it) and posts its EHR id back
    (`POST /api/appointment-requests/{id}/scheduled`). Each visit's step is kept in `chrome.storage.local` (ids and
    times only), so a visit that was filled but not found saved never gets a second slot by itself: the panel says so
    and offers **Fill again**.
  - **A move or cancel** the desk made after the visit was in the EHR: the card says where it is and where it goes (or
    that it is cancelled). The operator changes it in Eyefinity; **Confirm it's moved** / **Confirm it's cancelled** reads the calendar and posts the result
    (`/scheduled` with the id, or `/cancelled`). Nothing is moved or cancelled by the extension.
  - **Alt+Shift+N** (change it at `chrome://extensions/shortcuts`) runs the highlighted card's next step while the
    Eyefinity tasks tab is open; finishing a card highlights the next one.
  - Opening the tab checks the calendar page is built the way ChartFill expects (`CHECK_CALENDAR`) and warns first if not.
  Both forms are bound from read-only captures (`src/forms/newAppointmentForm.config.ts`,
  `src/forms/newPatientForm.config.ts`). Open-slot, search and fill were confirmed live on 2026-11-30; the post-back,
  the saved-visit match, move/cancel tasks and the auto-continue were built the same day and have not been run live.
  After reloading the extension, reload the Eyefinity tab (F5) too, or the web app says "Not connected to Eyefinity".
  `npm run mock-requests` is a local stand-in (`http://localhost:8788`,
  code `demo-code`). `src/api/pendingRequests.live.test.ts` runs the same calls against a real `dr-app-api` when
  `CHARTFILL_LIVE_API` and `CHARTFILL_LIVE_CODE` are set (use a scratch database); it is skipped otherwise.
- **Booking clash check for the web app (built, not yet run live):** the New appointment page asks for the provider's day
  (`READ_DAY` → `READ_EHR_DAY`); the extension reads it from the Eyefinity calendar only when the calendar shows that
  provider and no dialog is open, so the operator's view is never changed.
- **Insurance fill (planned):** `scripts/capture-insurance-readonly.js` captures Eyefinity's patient insurance form
  (read-only, no values); the fill is built from its output.
- **Patient search for the web app (built):** `appointment-web` (https://scheduler.drpriya.com, or localhost:5173 in
  development) asks for existing patients through `entrypoints/webapp-bridge.content.ts`; the extension runs Eyefinity's own
  `Patient/Search` in the operator's open, signed-in Eyefinity tab (read-only) and returns demographics. Add a new web
  origin to `ALLOWED_ORIGINS` there and to its `matches`. `scripts/capture-patient-search-readonly.js` re-captures the request.
- **Fill from record (removed 2026-11-30):** the old Fill tab (capture a page's fields, send them to a server, fill the
  answer, with Demo/Live, API key, undo and an activity log) is gone, with its server client and mock. Exam data entry
  will get its own tab; the exam form config and the fill engine below stay for it. The old contract is kept for
  reference in [docs/api-contract.md](docs/api-contract.md).
