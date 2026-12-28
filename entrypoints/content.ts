import { formRegistry } from '../src/forms/registry';
import { detectForm } from '../src/forms/detectForm';
import { captureSchema } from '../src/capture/captureSchema';
import { bindSpecs } from '../src/capture/bindFields';
import { readValidationDialog } from '../src/calendar/validationDialog';
import { watchSave } from '../src/calendar/saveOutcome';
import { sleep, useSleeper } from '../src/timing/sleep';
import { buildRequest, extractContext } from '../src/capture/buildRequest';
import { planWriteBack } from '../src/capture/planWriteBack';
import { applyWrites } from '../src/capture/applyWrites';
import { notify, setNativeValue } from '../src/capture/domEvents';
import type { CapturedField, FieldRequest } from '../src/capture/types';
import { prepareExam } from '../src/forms/examRows';
import { readChart, saveButton, writeChart } from '../src/patientUpdate/chart';
import { pickableRow, readResultRows } from '../src/patientSearch/pickRow';
import {
  isApplyFillRequest,
  isPrepareExamRequest,
  isCaptureSchemaRequest,
  isDetectFormRequest,
  isReadChartRequest,
  isSaveChartRequest,
  isVisitNoteRequest,
  type VisitNoteResponse,
  type SaveChartResponse,
  isClickNewPatientRequest,
  isFetchAppointmentsRequest,
  isOpenSlotRequest,
  isReadDayRequest,
  isFindVisitRequest,
  isCheckCalendarRequest,
  isReadApptSlotRequest,
  isReadApptFieldsRequest,
  isClickSearchRequest,
  isSelectPatientRowRequest,
  isEhrStatusRequest,
  isSearchEhrPatientsRequest,
  isVerifyEhrPatientRequest,
  isSetConfirmationRequest,
  isPressSaveRequest,
  isPressScheduleRequest,
  isCancelVisitRequest,
  isOpenVisitRequest,
  isCloseApptDialogRequest,
  type CloseApptDialogResponse,
  type SetConfirmationResponse,
  type PressSaveResponse,
  type ApplyFillResponse,
  type CaptureSchemaResponse,
  type ClickNewPatientResponse,
  type DetectFormResponse,
  type FetchAppointmentsResponse,
} from '../src/messages';

// Limited to the confirmed target EHR host. Add hosts here as new form types
// on other domains are confirmed.
export default defineContentScript({
  matches: ['https://pm.eyefinity.com/*'],
  main() {
    // Waits go through the background, whose timers Chrome does not slow down when this tab is hidden. If the extension
    // context is gone, fall back to a plain timer.
    useSleeper((ms) =>
      browser.runtime.sendMessage({ type: 'WAKE_AFTER', ms }).then(
        () => undefined,
        () => new Promise<void>((r) => setTimeout(r, ms)),
      ),
    );
    // The page-world bridge has no extension API, so it asks here for the same unthrottled wait.
    document.addEventListener('chartfill:wake-request', (event) => {
      try {
        const { id, ms } = JSON.parse(String((event as CustomEvent<unknown>).detail)) as { id: string; ms: number };
        void sleep(ms).then(() => document.dispatchEvent(new CustomEvent('chartfill:wake-response', { detail: JSON.stringify({ id }) })));
      } catch {
        // Not a wake request.
      }
    });

    // On the Edit Exam page, tell the background when the operator clicks "Save and Price Exam" (never pressed by ChartFill),
    // so it can notice the exam was saved. Fire and forget: it only matters if the page then leaves the unsaved exam.
    if (location.pathname.toLowerCase() === '/patient/newexam') {
      document.addEventListener(
        'click',
        (event) => {
          const button = (event.target as Element | null)?.closest?.('button, input[type=submit], input[type=button], a');
          const label = button instanceof HTMLInputElement ? button.value : button?.textContent;
          if (label && /save\s+and\s+price/i.test(label)) browser.runtime.sendMessage({ type: 'EXAM_SAVE_CLICKED' }).catch(() => undefined);
        },
        true,
      );
    }

    // The key -> field map for the latest capture.
    let lastCapture: {
      request: FieldRequest;
      bound: Map<string, CapturedField>;
      notBound: string[];
      labels: Record<string, string>;
    } | null = null;

    // The page-world bridge (page-bridge.content.ts) redraws select widgets such as bootstrap-select after we set the native <select>.
    const refreshWidget = (selector: string) =>
      document.dispatchEvent(new CustomEvent('chartfill:refresh', { detail: selector }));

    /** Asks the page-world bridge to read the EHR and passes its answer (without our request id) back. */
    function relayEhr(op: Record<string, unknown>, sendResponse: (r: unknown) => void): true {
      const requestId = crypto.randomUUID();
      const finish = (r: unknown) => {
        document.removeEventListener('chartfill:patient-search-response', onResponse);
        clearTimeout(timer);
        sendResponse(r);
      };
      const onResponse = (event: Event) => {
        try {
          const { requestId: id, ...rest } = JSON.parse(String((event as CustomEvent<unknown>).detail)) as { requestId: string };
          if (id === requestId) finish(rest);
        } catch {
          // Not our reply.
        }
      };
      const timer = setTimeout(() => finish({ ok: false, error: 'Eyefinity did not answer. Reload the Eyefinity page and try again.' }), 30_000);
      document.addEventListener('chartfill:patient-search-response', onResponse);
      document.dispatchEvent(new CustomEvent('chartfill:patient-search-request', { detail: JSON.stringify({ requestId, ...op }) }));
      return true;
    }

    // #addApptModal is position:fixed, so offsetParent cannot tell whether something in it shows.
    const shown = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    /** Is the Add New Patient form showing? Is the Add Appointment dialog showing? */
    const patientShown = () => [...document.querySelectorAll<HTMLElement>('input[id^="ui-id-"][id$="_primaryPhone"]')].some(shown);
    const apptShown = () => {
      const modal = document.querySelector<HTMLElement>('#addApptModal');
      return !!modal && modal.classList.contains('show') && getComputedStyle(modal).display !== 'none';
    };
    /** A radio's label: <label for>, a wrapping <label>, else the text right after it. */
    const radioLabel = (r: HTMLInputElement) => {
      const text = (n: Node | null | undefined) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const byFor = r.id ? document.querySelector(`label[for="${CSS.escape(r.id)}"]`) : null;
      return text(byFor) || text(r.closest('label')) || text(r.nextSibling) || text(r.nextElementSibling);
    };

    function detectFormConfig() {
      return detectForm(formRegistry, window.location.href, document);
    }

    function detectFormType(): string | null {
      return detectFormConfig()?.formType ?? null;
    }

    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (isDetectFormRequest(message)) {
        const response: DetectFormResponse = { formType: detectFormType() };
        sendResponse(response);
        return undefined;
      }

      if (isReadChartRequest(message)) {
        sendResponse(readChart(document));
        return undefined;
      }

      // An existing patient's chart: types the changed values and presses its own Save, once. A "copy to dependents"
      // question is always cancelled: only this patient changed.
      if (isSaveChartRequest(message)) {
        void (async (): Promise<SaveChartResponse> => {
          let pressed = false;
          try {
            await sleep(1500); // the page finishes setting itself up after the patient appears
            await writeChart(document, message.values, sleep, refreshWidget);
            // Looked for after typing: the page may only enable Save once something has changed.
            let save = saveButton(document, shown);
            for (let waited = 0; typeof save === 'string' && waited < 10_000; waited += 500) {
              await sleep(500);
              save = saveButton(document, shown);
            }
            if (typeof save === 'string') return { ok: false, pressed, error: save };
            await sleep(1200);
            save.click();
            pressed = true;
            const end = Date.now() + 5000;
            while (Date.now() < end) {
              await sleep(250);
              const cancel = document.querySelector<HTMLElement>('#btnCancelUpdateDependents');
              if (cancel && shown(cancel)) {
                cancel.click();
                break;
              }
            }
            return { ok: true, pressed };
          } catch (error) {
            return { ok: false, pressed, error: error instanceof Error ? error.message : String(error) };
          }
        })().then(sendResponse);
        return true;
      }

      if (isCaptureSchemaRequest(message)) {
        try {
          const config = detectFormConfig();
          if (!config) {
            sendResponse({ ok: false, error: 'This page is not a recognized form.' } satisfies CaptureSchemaResponse);
            return undefined;
          }
          const schema = captureSchema(document, config.formType, { scope: config.scope });
          const { bound, missing, ambiguous } = bindSpecs(document, schema, config.fields);
          const request = buildRequest(
            crypto.randomUUID(),
            config.formType,
            extractContext(window.location.href, config.context),
            bound.keys(),
          );
          // Kept in memory only: the key -> field map the write-back step will use. Selectors never leave this script.
          lastCapture = {
            request,
            bound,
            notBound: [...missing, ...ambiguous],
            labels: Object.fromEntries(config.fields.map((f) => [f.key, f.title ?? f.key])),
          };
          const response: CaptureSchemaResponse = {
            ok: true,
            request,
            report: {
              discovered: schema.fields.length,
              missing,
              ambiguous,
              labels: Object.fromEntries(config.fields.map((f) => [f.key, f.title ?? f.key])),
            },
          };
          sendResponse(response);
        } catch (error) {
          const response: CaptureSchemaResponse = {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          };
          sendResponse(response);
        }
        return undefined;
      }

      if (isFetchAppointmentsRequest(message)) {
        // The calendar lives in the page's own JS world; ask the bridge (appointments-bridge.content.ts) and relay its answer.
        const requestId = crypto.randomUUID();
        const finish = (r: FetchAppointmentsResponse) => {
          document.removeEventListener('chartfill:appointments-response', onResponse);
          clearTimeout(timer);
          sendResponse(r);
        };
        const onResponse = (event: Event) => {
          try {
            const payload = JSON.parse(String((event as CustomEvent<unknown>).detail)) as { requestId: string } & FetchAppointmentsResponse;
            if (payload.requestId !== requestId) return;
            finish(payload.ok
              ? { ok: true, appointments: payload.appointments, incompleteWeeks: payload.incompleteWeeks, lookupFailures: payload.lookupFailures, provider: payload.provider }
              : { ok: false, error: payload.error });
          } catch {
            // Not our reply.
          }
        };
        const timer = setTimeout(
          () => finish({ ok: false, error: 'The calendar did not answer. Open Appointments > Calendar and reload the page.' }),
          10 * 60_000,
        );
        document.addEventListener('chartfill:appointments-response', onResponse);
        document.dispatchEvent(
          new CustomEvent('chartfill:appointments-request', {
            detail: JSON.stringify({ requestId, from: message.from, to: message.to }),
          }),
        );
        return true;
      }

      // These three read the EHR in the page's own JS world (appointments-bridge.content.ts) and relay its answer.
      if (isSearchEhrPatientsRequest(message)) return relayEhr({ op: 'search', query: message.query }, sendResponse);
      if (isEhrStatusRequest(message)) return relayEhr({ op: 'status' }, sendResponse);
      if (isVerifyEhrPatientRequest(message)) return relayEhr({ op: 'verify', patient: message.patient }, sendResponse);
      if (isOpenSlotRequest(message)) {
        return relayEhr({ op: 'openSlot', slot: { provider: message.provider, date: message.date, startTime: message.startTime, endTime: message.endTime } }, sendResponse);
      }
      if (isReadDayRequest(message)) {
        return relayEhr({ op: 'readDay', day: { date: message.date, provider: message.provider, switchProvider: message.switchProvider, whileDialogOpen: message.whileDialogOpen } }, sendResponse);
      }
      if (isFindVisitRequest(message)) return relayEhr({ op: 'findVisit', find: { appointmentId: message.appointmentId, from: message.from, to: message.to } }, sendResponse);
      if (isCheckCalendarRequest(message)) return relayEhr({ op: 'checkPage' }, sendResponse);
      if (isCancelVisitRequest(message)) {
        const { appointmentId, lastName, provider, date, startTime } = message;
        return relayEhr({ op: 'cancelVisit', cancel: { appointmentId, lastName, provider, date, startTime } }, sendResponse);
      }
      if (isOpenVisitRequest(message)) return relayEhr({ op: 'openVisit', appointmentId: message.appointmentId }, sendResponse);

      if (isReadApptSlotRequest(message)) {
        const text = (sel: string) => (document.querySelector<HTMLElement>(`#addApptModal ${sel}`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
        const modal = document.querySelector<HTMLElement>('#addApptModal');
        sendResponse({
          ok: true,
          open: !!modal && modal.classList.contains('show') && getComputedStyle(modal).display !== 'none',
          resource: text('#resourcename'),
          date: text('#appointmentDate'),
          time: document.querySelector<HTMLInputElement>('#addApptModal #appointmentTime')?.value ?? '',
        });
        return undefined;
      }

      // What the open dialog's Service type, Duration and Time show right now (read-only).
      if (isReadApptFieldsRequest(message)) {
        const modal = document.querySelector<HTMLElement>('#addApptModal');
        const open = !!modal && modal.classList.contains('show') && getComputedStyle(modal).display !== 'none';
        const pick = (sel: string) => {
          const o = document.querySelector<HTMLSelectElement>(`#addApptModal ${sel}`)?.selectedOptions[0];
          return { text: (o?.text ?? '').replace(/\s+/g, ' ').trim(), value: o?.value ?? '' };
        };
        const type = pick('select#serviceTypes');
        const duration = pick('select#appointmentDuration');
        sendResponse(
          open
            ? { ok: true, open, type: type.text, typeValue: type.value, duration: duration.text, durationValue: duration.value, time: document.querySelector<HTMLInputElement>('#addApptModal #appointmentTime')?.value ?? '' }
            : { ok: false, error: 'The appointment form is not open.' },
        );
        return undefined;
      }

      // Clicks the single result row (the panel has already checked name and birth date), then waits for Eyefinity to
      // unlock the Service type, which is how the dialog shows a patient has been chosen.
      if (isSelectPatientRowRequest(message)) {
        void (async () => {
          // Read the table again: it must still show exactly the one person the card names, or nothing is clicked.
          const tr = pickableRow(document.querySelector('#addApptModal table[id^="DataTables_Table_"]'), message.want);
          if (!tr) return sendResponse({ ok: false, error: 'The search no longer shows exactly this patient. Pick the patient yourself.' });
          tr.querySelector<HTMLElement>('td')!.click();
          const service = () => document.querySelector<HTMLSelectElement>('#addApptModal select#serviceTypes');
          const end = Date.now() + 6000;
          while (Date.now() < end && service()?.disabled !== false) await sleep(150);
          await sleep(500);
          sendResponse(service()?.disabled === false ? { ok: true } : { ok: false, error: 'Eyefinity did not take the patient. Click the patient row yourself.' });
        })();
        return true;
      }

      // Presses the dialog's Search (a read-only lookup) and reports how many patients Eyefinity listed. Never picks one.
      if (isClickSearchRequest(message)) {
        void (async () => {
          const button = document.querySelector<HTMLButtonElement>('#addApptModal button.patientSearch_btnSearch');
          if (!button || button.disabled) return sendResponse({ ok: false, error: 'Could not find the Search button in Eyefinity. Press Search yourself.' });
          button.click();
          // The result table is redrawn by the page; give it time to start, then wait until it stops changing.
          await sleep(1200);
          const read = () => document.querySelector('#addApptModal table[id^="DataTables_Table_"] tbody')?.textContent ?? '';
          let last = read();
          let same = 0;
          for (let i = 0; i < 80 && same < 4; i++) {
            await sleep(150);
            const now = read();
            same = now === last ? same + 1 : 0;
            last = now;
          }
          const rows = readResultRows(document.querySelector('#addApptModal table[id^="DataTables_Table_"]')).map((x) => x.row);
          sendResponse(same >= 4 ? { ok: true, found: rows.length, rows } : { ok: false, error: 'Eyefinity did not finish searching. Press Search yourself.' });
        })();
        return true;
      }

      // Presses "+ Patient" in the Add Appointment dialog, but only when Eyefinity has enabled it (after a search that
      // found nobody). It opens the Add New Patient form; nothing is saved.
      if (isClickNewPatientRequest(message)) {
        void (async () => {
          const visible = (el: HTMLElement) => el.offsetParent !== null;
          const button = [...document.querySelectorAll<HTMLButtonElement>('#addApptModal button')].find(
            (b) => visible(b) && /^\+\s*Patient$/.test((b.textContent ?? '').replace(/\s+/g, ' ').trim()),
          );
          let response: ClickNewPatientResponse;
          if (!button) response = { ok: true, state: 'absent' };
          else if (button.disabled) response = { ok: true, state: 'disabled' };
          else {
            button.click();
            const end = Date.now() + 4000;
            const formShown = () => [...document.querySelectorAll<HTMLElement>('input[id^="ui-id-"][id$="_primaryPhone"]')].some(visible);
            while (Date.now() < end && !formShown()) await sleep(100);
            // The form shows at once but loads its drop-down lists (and copies the searched name in) a moment later, and
            // would overwrite anything filled before then. Wait until the lists are there, then let it settle.
            const phone = [...document.querySelectorAll<HTMLElement>('input[id^="ui-id-"][id$="_primaryPhone"]')].find(visible);
            const prefix = phone ? phone.id.replace(/primaryPhone$/, '') : '';
            const listed = (suffix: string) => ((document.getElementById(prefix + suffix) as HTMLSelectElement | null)?.options.length ?? 0) > 1;
            const lists = ['title', 'suffix', 'primaryPhoneType'];
            // The required (MU) lists load the same way; waited for only where the form has them.
            const later = ['referral', 'preferredLanguage', 'race', 'ethnicity'].filter((s) => document.getElementById(prefix + s));
            const loaded = () => lists.every(listed) && later.every(listed);
            while (prefix && Date.now() < end + 6000 && !loaded()) await sleep(100);
            if (formShown()) await sleep(1000);
            response = formShown() && (!prefix || lists.every(listed))
              ? { ok: true, state: 'clicked' }
              : { ok: false, error: 'The Add New Patient form did not open. Press + Patient in Eyefinity yourself.' };
          }
          sendResponse(response);
        })();
        return true;
      }

      // Ticks one Confirmation Status radio in the open Add Appointment dialog, found by its label text.
      if (isSetConfirmationRequest(message)) {
        const want = message.label.toLowerCase();
        const radios = [...document.querySelectorAll<HTMLInputElement>('#addApptModal input[type="radio"]')].filter(
          (r) => shown(r) && radioLabel(r).toLowerCase() === want,
        );
        if (radios.length !== 1) {
          sendResponse({ ok: false, error: `Could not find the "${message.label}" Confirmation Status in Eyefinity. Tick it yourself.` } satisfies SetConfirmationResponse);
          return undefined;
        }
        if (!radios[0]!.checked) radios[0]!.click();
        sendResponse((radios[0]!.checked ? { ok: true } : { ok: false, error: `Eyefinity did not take "${message.label}". Tick it yourself.` }) satisfies SetConfirmationResponse);
        return undefined;
      }

      const saveWatchDeps = (stillOpen: () => boolean) => ({
        now: () => Date.now(),
        sleep,
        readWarning: () => readValidationDialog(document, shown),
        stillOpen,
        validationTextShown: () => /Appointment Validation/i.test(document.body.innerText),
        pageErrors: () =>
          [...document.querySelectorAll<HTMLElement>('#addApptModal .field-validation-error, #addApptModal .text-danger, #addApptModal .alert, .bootbox .modal-body, .toast-message')]
            .filter(shown)
            .map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .slice(0, 3)
            .join(' '),
      });

      // Presses Eyefinity's own Save on the showing form, once, then waits for that form to close. A form that stays open
      // (a required field, a warning) is reported with the page's message; Save is never pressed a second time.
      if (isPressSaveRequest(message)) {
        void (async () => {
          const buttons = [...document.querySelectorAll<HTMLElement>('#addApptModal button, #addApptModal input[type="button"], #addApptModal input[type="submit"], #addApptModal a.btn')].filter(
            (b) => shown(b) && /^save$/i.test(((b as HTMLInputElement).value || b.textContent || '').replace(/\s+/g, ' ').trim()),
          );
          if (buttons.length !== 1 || (buttons[0] as HTMLButtonElement).disabled) {
            return sendResponse({ ok: false, pressed: false, error: 'Could not find a single Save button in Eyefinity. Check the form and click Save yourself.' } satisfies PressSaveResponse);
          }
          const stillOpen = message.form === 'patient' ? patientShown : apptShown;
          buttons[0]!.click();
          sendResponse(await watchSave(saveWatchDeps(stillOpen)));
        })();
        return true;
      }

      // Presses "Schedule appointment" once more on the Appointment Validation dialog, without pressing Save. The runner asks
      // only after the calendar showed no visit.
      if (isPressScheduleRequest(message)) {
        void (async () => {
          if (!readValidationDialog(document, shown)) {
            return sendResponse({ ok: false, pressed: false, error: 'Eyefinity is not showing its Appointment Validation dialog.' } satisfies PressSaveResponse);
          }
          sendResponse(await watchSave(saveWatchDeps(apptShown)));
        })();
        return true;
      }

      // Closes the Add Appointment dialog without saving, by pressing its own Cancel once. Several possible buttons are
      // never guessed between; a dialog that stays open (a "discard changes?" prompt) is left for a person.
      if (isCloseApptDialogRequest(message)) {
        void (async () => {
          if (patientShown()) {
            return sendResponse({ ok: false, error: 'The Add New Patient form is open in Eyefinity. Close it yourself, then press Stop this booking again.' } satisfies CloseApptDialogResponse);
          }
          if (!apptShown()) return sendResponse({ ok: true, wasOpen: false } satisfies CloseApptDialogResponse);
          const textOf = (b: HTMLElement) => ((b as HTMLInputElement).value || b.textContent || '').replace(/\s+/g, ' ').trim();
          const inModal = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(shown);
          const buttons = inModal('#addApptModal button, #addApptModal input[type="button"], #addApptModal input[type="submit"], #addApptModal a.btn').filter((b) => !/save|schedule/i.test(textOf(b)));
          const cancels = buttons.filter((b) => textOf(b).toLowerCase() === 'cancel');
          const closers = inModal('#addApptModal [data-dismiss="modal"], #addApptModal [data-bs-dismiss="modal"], #addApptModal [aria-label="Close"]');
          const target = cancels.length === 1 ? cancels[0] : cancels.length === 0 && closers.length === 1 ? closers[0] : undefined;
          if (!target) {
            return sendResponse({ ok: false, error: "Could not find Eyefinity's Cancel on the Add Appointment dialog. Close it yourself without saving, then press Stop this booking again." } satisfies CloseApptDialogResponse);
          }
          target.click();
          const end = Date.now() + 5000;
          let closedSince = 0;
          while (Date.now() < end) {
            await sleep(200);
            if (apptShown()) closedSince = 0;
            else {
              closedSince ||= Date.now();
              if (Date.now() - closedSince >= 500) return sendResponse({ ok: true, wasOpen: true } satisfies CloseApptDialogResponse);
            }
          }
          sendResponse({ ok: false, error: 'The Add Appointment dialog did not close. Close it yourself without saving, then press Stop this booking again.' } satisfies CloseApptDialogResponse);
        })();
        return true;
      }

      // The Appointment Note of the open dialog: reads it, or sets it (`set`) and reads it back. Nothing is saved here.
      if (isVisitNoteRequest(message)) {
        const boxes = document.querySelectorAll<HTMLTextAreaElement>('#addApptModal textarea#note');
        const box = apptShown() && boxes.length === 1 ? boxes[0]! : null;
        if (!box || (message.set !== undefined && (box.disabled || box.readOnly))) {
          sendResponse({ ok: false, error: 'Could not use the Appointment Note box in Eyefinity.' } satisfies VisitNoteResponse);
          return undefined;
        }
        if (message.set !== undefined) {
          setNativeValue(box, message.set);
          notify(box);
        }
        sendResponse({ ok: true, value: box.value, maxLength: box.maxLength } satisfies VisitNoteResponse);
        return undefined;
      }

      // Edit Exam: wait for the form, add the Procedure/PQRS rows the fill needs, resolve the provider's name.
      if (isPrepareExamRequest(message)) {
        prepareExam(document, message).then(sendResponse, (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        return true;
      }

      if (isApplyFillRequest(message)) {
        const respond = (r: ApplyFillResponse) => sendResponse(r);
        const capture = lastCapture;
        if (!capture) {
          respond({ ok: false, error: 'Nothing captured yet. Read the page first.' });
          return undefined;
        }
        const plan = planWriteBack(capture.request, capture.bound, message.response);
        if (plan.error) {
          respond({ ok: false, error: plan.error });
          return undefined;
        }
        // Filling waits for fields the page enables step by step, so it answers asynchronously.
        applyWrites(document, plan.writes, { onChanged: refreshWidget, overwrite: message.overwrite })
          .then(({ results }) => {
            respond({
              ok: true,
              report: { results, noData: plan.noData, notBound: capture.notBound, labels: capture.labels },
            });
          })
          .catch((error) => respond({ ok: false, error: error instanceof Error ? error.message : String(error) }));
        return true;
      }

      return undefined;
    });
  },
});
