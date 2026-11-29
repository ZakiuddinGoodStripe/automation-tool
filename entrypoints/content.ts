import { formRegistry } from '../src/forms/registry';
import { detectForm } from '../src/forms/detectForm';
import { captureSchema } from '../src/capture/captureSchema';
import { bindSpecs } from '../src/capture/bindFields';
import { buildRequest, extractContext } from '../src/capture/buildRequest';
import { planWriteBack } from '../src/capture/planWriteBack';
import { applyWrites } from '../src/capture/applyWrites';
import type { CapturedField, FieldRequest } from '../src/capture/types';
import {
  isApplyFillRequest,
  isCaptureSchemaRequest,
  isDetectFormRequest,
  isClickNewPatientRequest,
  isFetchAppointmentsRequest,
  isOpenSlotRequest,
  isReadDayRequest,
  isCheckCalendarRequest,
  isReadApptSlotRequest,
  isClickSearchRequest,
  isSelectPatientRowRequest,
  isEhrStatusRequest,
  isSearchEhrPatientsRequest,
  isVerifyEhrPatientRequest,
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
              ? { ok: true, appointments: payload.appointments, incompleteWeeks: payload.incompleteWeeks, lookupFailures: payload.lookupFailures }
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
        return relayEhr({ op: 'openSlot', slot: { provider: message.provider, date: message.date, startTime: message.startTime } }, sendResponse);
      }
      if (isReadDayRequest(message)) {
        return relayEhr({ op: 'readDay', day: { date: message.date, provider: message.provider, switchProvider: message.switchProvider } }, sendResponse);
      }
      if (isCheckCalendarRequest(message)) return relayEhr({ op: 'checkPage' }, sendResponse);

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

      // Clicks the single result row (the panel has already checked name and birth date), then waits for Eyefinity to
      // unlock the Service type, which is how the dialog shows a patient has been chosen.
      if (isSelectPatientRowRequest(message)) {
        void (async () => {
          const rows = [...document.querySelectorAll<HTMLElement>('#addApptModal table[id^="DataTables_Table_"] tbody tr')].filter((tr) => tr.querySelectorAll('td').length > 1);
          if (rows.length !== 1) return sendResponse({ ok: false, error: 'The search no longer shows exactly one patient. Pick the patient yourself.' });
          rows[0]!.querySelector<HTMLElement>('td')!.click();
          const service = () => document.querySelector<HTMLSelectElement>('#addApptModal select#serviceTypes');
          const end = Date.now() + 6000;
          while (Date.now() < end && service()?.disabled !== false) await new Promise((r) => setTimeout(r, 150));
          await new Promise((r) => setTimeout(r, 500));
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
          await new Promise((r) => setTimeout(r, 1200));
          const read = () => document.querySelector('#addApptModal table[id^="DataTables_Table_"] tbody')?.textContent ?? '';
          let last = read();
          let same = 0;
          for (let i = 0; i < 80 && same < 4; i++) {
            await new Promise((r) => setTimeout(r, 150));
            const now = read();
            same = now === last ? same + 1 : 0;
            last = now;
          }
          const table = document.querySelector('#addApptModal table[id^="DataTables_Table_"]');
          const heads = [...(table?.querySelectorAll('thead th') ?? [])].map((th) => (th.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase());
          const col = (label: string) => heads.findIndex((h) => h.startsWith(label));
          const [cLast, cFirst, cDob] = [col('last name'), col('first name'), col('d.o.b')];
          const rows = [...(table?.querySelectorAll('tbody tr') ?? [])]
            .filter((tr) => tr.querySelectorAll('td').length > 1)
            .map((tr) => {
              const cells = [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim());
              return { last: cells[cLast] ?? '', first: cells[cFirst] ?? '', dob: cells[cDob] ?? '' };
            });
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
            while (Date.now() < end && !formShown()) await new Promise((r) => setTimeout(r, 100));
            // The form shows at once but loads its drop-down lists (and copies the searched name in) a moment later, and
            // would overwrite anything filled before then. Wait until the lists are there, then let it settle.
            const phone = [...document.querySelectorAll<HTMLElement>('input[id^="ui-id-"][id$="_primaryPhone"]')].find(visible);
            const prefix = phone ? phone.id.replace(/primaryPhone$/, '') : '';
            const listed = (suffix: string) => ((document.getElementById(prefix + suffix) as HTMLSelectElement | null)?.options.length ?? 0) > 1;
            const lists = ['title', 'suffix', 'primaryPhoneType'];
            while (prefix && Date.now() < end + 6000 && !lists.every(listed)) await new Promise((r) => setTimeout(r, 100));
            if (formShown()) await new Promise((r) => setTimeout(r, 1000));
            response = formShown() && (!prefix || lists.every(listed))
              ? { ok: true, state: 'clicked' }
              : { ok: false, error: 'The Add New Patient form did not open. Press + Patient in Eyefinity yourself.' };
          }
          sendResponse(response);
        })();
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
        applyWrites(document, plan.writes, { onChanged: refreshWidget })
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
